/**
 * Comments (M4): threads pinned to a widget (they follow it) or to a point on
 * the board. Reading: anyone who can view the board. Writing: the same people
 * as chat (logged-in viewers and up; guests on public-edit boards when chat is
 * allowed for them). Resolving: whoever wrote in the thread, editors and the
 * owner. Deleting a comment: its author, the owner, instance admins.
 * Changes are pushed as a "comments changed" hint; clients refetch.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { LIMITS } from "@hiroba/shared";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, policyOf } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";
import type { Secrets } from "../secrets.ts";

const params = z.object({ id: z.string().min(1).max(64) });
const threadParams = params.extend({ threadId: z.string().min(1).max(64) });
const coord = z.number().finite().min(-LIMITS.maxCoord).max(LIMITS.maxCoord);
const body = z.string().trim().min(1).max(2000);
/** user ids the writer @mentioned (the composer sends them alongside the text) */
const mentions = z.array(z.string().min(1).max(64)).max(20).default([]);

interface ThreadRow {
  id: string;
  widget_id: string | null;
  x: number;
  y: number;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
  [k: string]: unknown;
}
interface CommentRow {
  id: string;
  thread_id: string;
  user_id: string | null;
  guest_id: string | null;
  author_name: string;
  body: string;
  created_at: Date;
  [k: string]: unknown;
}

export function commentRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets) {
  const posting = new RateLimiter(20, 10_000);

  async function view(req: FastifyRequest, boardId: string) {
    const a = await boardAccess(db, boardId, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    return a!;
  }
  /** who may write here, or a refusal (same rules as chat) */
  async function writer(req: FastifyRequest, boardId: string) {
    const a = await view(req, boardId);
    if (a.role === "guest" && !policyOf(a.board).guestPolicy.canChat) fail(403, "forbidden", "このボードではゲストはコメントできません");
    const guest = a.role === "guest" && !req.user ? req.guest : null;
    if (!req.user && !guest) fail(401, "login_required", "ログインするとコメントできます");
    if (await sync.isBanned(boardId, { userId: req.user?.id ?? null, guestId: guest?.id ?? null, ipHash: secrets.ipHash(req.ip) }))
      fail(403, "banned", "このボードには書き込めません");
    const key = req.user ? `u:${req.user.id}` : `g:${guest!.id}`;
    if (!posting.take(key)) fail(429, "too_many", "送信が多すぎます。少し待ってください");
    return { a, userId: req.user?.id ?? null, guestId: guest?.id ?? null, name: req.user?.displayName ?? guest!.displayName };
  }
  const changed = (boardId: string) => sync.broadcast(boardId, { type: "comments" });

  /** Of the people the writer @mentioned, those who can see this board (others are dropped silently). */
  async function mentionable(boardId: string, ids: string[]) {
    const out: string[] = [];
    for (const uid of new Set(ids)) {
      const a = await boardAccess(db, boardId, uid);
      const u = a && (await db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [uid]));
      if (u && !u.disabled_at) out.push(uid);
    }
    return out;
  }

  /**
   * Notifications for a new comment: a "mention" for everyone @mentioned, a
   * "reply" for the others who wrote in the thread before. Never for the writer.
   */
  async function notify(boardId: string, threadId: string, commentId: string, w: { userId: string | null; name: string }, text: string, mentioned: string[]) {
    const earlier = await db.query<{ user_id: string }>(
      "SELECT DISTINCT user_id FROM comments WHERE thread_id = $1 AND user_id IS NOT NULL AND id <> $2 AND deleted_at IS NULL",
      [threadId, commentId],
    );
    const targets = new Map<string, "mention" | "reply">();
    for (const { user_id } of earlier) if ((await boardAccess(db, boardId, user_id)) !== null) targets.set(user_id, "reply");
    for (const uid of mentioned) targets.set(uid, "mention");
    if (w.userId) targets.delete(w.userId);
    const excerpt = text.replace(/\s+/g, " ").slice(0, 140);
    for (const [uid, kind] of targets)
      await db.query(
        "INSERT INTO notifications (id, user_id, kind, board_id, thread_id, comment_id, actor_name, excerpt) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [newId(), uid, kind, boardId, threadId, commentId, w.name, excerpt],
      );
  }

  app.get("/api/boards/:id/comments", async (req) => {
    const { id } = parse(params, req.params);
    await view(req, id);
    const threads = await db.query<ThreadRow>("SELECT * FROM comment_threads WHERE board_id = $1 ORDER BY created_at LIMIT 1000", [id]);
    const comments = await db.query<CommentRow>(
      "SELECT id, thread_id, user_id, guest_id, author_name, body, mentions, created_at FROM comments WHERE board_id = $1 AND deleted_at IS NULL ORDER BY created_at",
      [id],
    );
    const read = req.user ? await db.one<{ read_at: Date }>("SELECT read_at FROM comment_reads WHERE board_id = $1 AND user_id = $2", [id, req.user.id]) : undefined;
    const byThread = new Map<string, CommentRow[]>();
    for (const c of comments) (byThread.get(c.thread_id) ?? byThread.set(c.thread_id, []).get(c.thread_id)!).push(c);
    return {
      threads: threads
        .filter((t) => byThread.has(t.id))
        .map((t) => ({
          id: t.id,
          widgetId: t.widget_id,
          x: t.x,
          y: t.y,
          resolved: !!t.resolved_at,
          createdAt: t.created_at,
          comments: byThread.get(t.id)!.map((c) => ({ id: c.id, authorId: c.user_id ?? c.guest_id, author: c.author_name, body: c.body, mentions: (c.mentions as string[] | undefined) ?? [], createdAt: c.created_at })),
        })),
      readAt: read?.read_at ?? null,
    };
  });

  app.post("/api/boards/:id/comments", async (req) => {
    const { id } = parse(params, req.params);
    const b = parse(z.object({ widgetId: z.string().min(1).max(64).optional(), x: coord, y: coord, body, mentions }), req.body);
    const w = await writer(req, id);
    const threadId = newId();
    const commentId = newId();
    const who = await mentionable(id, b.mentions);
    await db.tx(async (q) => {
      await q.query("INSERT INTO comment_threads (id, board_id, widget_id, x, y) VALUES ($1, $2, $3, $4, $5)", [threadId, id, b.widgetId ?? null, b.x, b.y]);
      await q.query("INSERT INTO comments (id, thread_id, board_id, user_id, guest_id, author_name, body, mentions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
        commentId, threadId, id, w.userId, w.guestId, w.name, b.body, who,
      ]);
    });
    await notify(id, threadId, commentId, w, b.body, who);
    changed(id);
    return { id: threadId };
  });

  app.post("/api/boards/:id/comments/:threadId/replies", async (req) => {
    const { id, threadId } = parse(threadParams, req.params);
    const b = parse(z.object({ body, mentions }), req.body);
    const w = await writer(req, id);
    const t = await db.one("SELECT 1 FROM comment_threads WHERE id = $1 AND board_id = $2", [threadId, id]);
    if (!t) fail(404, "not_found");
    const commentId = newId();
    const who = await mentionable(id, b.mentions);
    await db.tx(async (q) => {
      await q.query("INSERT INTO comments (id, thread_id, board_id, user_id, guest_id, author_name, body, mentions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
        commentId, threadId, id, w.userId, w.guestId, w.name, b.body, who,
      ]);
      // a reply reopens a resolved thread
      await q.query("UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL, updated_at = now() WHERE id = $1", [threadId]);
    });
    await notify(id, threadId, commentId, w, b.body, who);
    changed(id);
    return { ok: true };
  });

  app.patch("/api/boards/:id/comments/:threadId", async (req) => {
    const { id, threadId } = parse(threadParams, req.params);
    const b = parse(z.object({ resolved: z.boolean().optional(), x: coord.optional(), y: coord.optional() }), req.body);
    const a = await view(req, id);
    if (!req.user && !req.guest) fail(401, "login_required");
    const wrote = await db.one("SELECT 1 FROM comments WHERE thread_id = $1 AND (user_id = $2 OR guest_id = $3) LIMIT 1", [threadId, req.user?.id ?? "", req.guest?.id ?? ""]);
    if (!wrote && !(req.user && atLeast(a.role, "editor"))) fail(403, "forbidden", "このスレッドを変更する権限がありません");
    const r = await db.query(
      `UPDATE comment_threads SET
          resolved_at = CASE WHEN $3::boolean IS NULL THEN resolved_at WHEN $3 THEN COALESCE(resolved_at, now()) ELSE NULL END,
          resolved_by = CASE WHEN $3::boolean IS NULL THEN resolved_by WHEN $3 THEN $4 ELSE NULL END,
          x = COALESCE($5, x), y = COALESCE($6, y), updated_at = now()
        WHERE id = $1 AND board_id = $2 RETURNING id`,
      [threadId, id, b.resolved ?? null, req.user?.id ?? null, b.x ?? null, b.y ?? null],
    );
    if (!r.length) fail(404, "not_found");
    changed(id);
    return { ok: true };
  });

  app.delete("/api/boards/:id/comments/:threadId/:commentId", async (req) => {
    const { id, threadId, commentId } = parse(threadParams.extend({ commentId: z.string().min(1).max(64) }), req.params);
    if (!req.user && !req.guest) fail(401, "login_required");
    const a = await view(req, id);
    const r = await db.query(
      `UPDATE comments SET deleted_at = now()
        WHERE id = $1 AND thread_id = $2 AND board_id = $3 AND deleted_at IS NULL AND (user_id = $4 OR guest_id = $5 OR $6) RETURNING id`,
      [commentId, threadId, id, req.user?.id ?? "", req.guest?.id ?? "", a.role === "owner" || !!req.user?.isAdmin],
    );
    if (!r.length) fail(404, "not_found");
    // the last comment gone: the thread goes too
    await db.query("DELETE FROM comment_threads WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = $1 AND deleted_at IS NULL)", [threadId]);
    changed(id);
    return { ok: true };
  });

  app.post("/api/boards/:id/comments/read", async (req) => {
    const { id } = parse(params, req.params);
    if (!req.user) return { ok: true }; // guests keep no read marker
    await view(req, id);
    await db.query(
      `INSERT INTO comment_reads (board_id, user_id, read_at) VALUES ($1, $2, now())
       ON CONFLICT (board_id, user_id) DO UPDATE SET read_at = now()`,
      [id, req.user.id],
    );
    return { ok: true };
  });
}
