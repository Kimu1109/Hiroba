/**
 * Moderation for a board's owner (and instance admins):
 *   who wrote recently, revert everything one writer did, ban them
 *   (user, guest, or a guest's IP), and handle reports.
 * Anyone who can view a board may report a widget or a chat message.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import type { Secrets } from "../secrets.ts";
import { boardAccess } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse, requireUser } from "../http.ts";
import { newId } from "../ids.ts";
import type { RepliesService } from "./replies.ts";

const idParam = z.object({ id: z.string().min(1).max(64) });
const actorKey = z.string().regex(/^(u|g):[\w-]{1,80}$/);

export function moderationRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets, replies?: RepliesService) {
  const reporting = new RateLimiter(10, 60 * 60_000);

  /** Board owners and instance admins moderate. */
  async function moderator(req: FastifyRequest, boardId: string) {
    const user = requireUser(req);
    const a = await boardAccess(db, boardId, user.id);
    if (!a) fail(404, "not_found");
    if (a!.role !== "owner" && !user.isAdmin) fail(403, "forbidden", "ボードのオーナーか管理者だけが使えます");
    return { user, board: a!.board };
  }

  app.get("/api/boards/:id/activity", async (req) => {
    const { id } = parse(idParam, req.params);
    await moderator(req, id);
    await sync.flushChanges();
    const rows = await db.query<{ actor_key: string; actor_name: string; widgets: string; created: string; reverted: boolean; first_at: Date; last_at: Date }>(
      // current names (guests rename themselves), falling back to the name at the time of the change
      `SELECT c.actor_key, COALESCE(max(g.display_name), max(u.display_name), max(c.actor_name)) AS actor_name,
              count(*) FILTER (WHERE c.reverted_at IS NULL)::text AS widgets,
              count(*) FILTER (WHERE c.created AND c.reverted_at IS NULL)::text AS created,
              bool_and(c.reverted_at IS NOT NULL) AS reverted,
              min(c.first_at) AS first_at, max(c.last_at) AS last_at
         FROM board_changes c
         LEFT JOIN guests g ON c.actor_key = 'g:' || g.id
         LEFT JOIN users u ON c.actor_key = 'u:' || u.id
        WHERE c.board_id = $1 GROUP BY c.actor_key ORDER BY max(c.last_at) DESC LIMIT 100`,
      [id],
    );
    return {
      actors: rows.map((r) => ({
        actorKey: r.actor_key,
        name: r.actor_name,
        guest: r.actor_key.startsWith("g:"),
        widgets: Number(r.widgets),
        created: Number(r.created),
        reverted: r.reverted,
        firstAt: r.first_at,
        lastAt: r.last_at,
      })),
    };
  });

  app.post("/api/boards/:id/revert", async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ actorKey, since: z.string().datetime({ offset: true }).optional(), deleteMessages: z.boolean().default(false) }), req.body);
    const { user } = await moderator(req, id);
    const r = await sync.revertActor(id, body.actorKey, user.id, body.since ? new Date(body.since) : undefined);
    let messages = 0;
    // their sticky-note replies (M11) go too
    const [k, who0] = [body.actorKey.slice(0, 1), body.actorKey.slice(2)];
    const repliesRemoved = (await replies?.removeByAuthor(id, k === "u" ? "user" : "guest", who0, body.since ? new Date(body.since) : undefined)) ?? 0;
    if (body.deleteMessages) {
      const [kind, who] = [body.actorKey.slice(0, 1), body.actorKey.slice(2)];
      const del = await db.query<{ id: string; room_id: string }>(
        `UPDATE chat_messages SET deleted_at = now() WHERE board_id = $1 AND deleted_at IS NULL AND ${kind === "u" ? "user_id" : "guest_id"} = $2
         RETURNING id, room_id`,
        [id, who],
      );
      del.forEach((m) => sync.broadcast(id, { type: "chat-delete", roomId: m.room_id, id: m.id }));
      messages = del.length;
    }
    return { reverted: { ...r, messages, replies: repliesRemoved } };
  });

  // ---- bans ----

  app.get("/api/boards/:id/bans", async (req) => {
    const { id } = parse(idParam, req.params);
    await moderator(req, id);
    const rows = await db.query<{ id: string; subject_type: string; label: string; reason: string; created_at: Date; until: Date | null }>(
      `SELECT id, subject_type, label, reason, created_at, until FROM bans
        WHERE board_id = $1 AND (until IS NULL OR until > now()) ORDER BY created_at DESC`,
      [id],
    );
    return { bans: rows.map((r) => ({ id: r.id, type: r.subject_type, label: r.label, reason: r.reason, createdAt: r.created_at, until: r.until })) };
  });

  app.post("/api/boards/:id/bans", async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ actorKey, includeIp: z.boolean().default(false), reason: z.string().max(200).default(""), hours: z.number().int().min(1).max(24 * 365).optional() }),
      req.body,
    );
    const { user, board } = await moderator(req, id);
    const [kind, who] = [body.actorKey.slice(0, 1), body.actorKey.slice(2)];
    if (kind === "u" && who === board.owner_id) fail(400, "cannot_ban_owner", "オーナーは締め出せません");
    const until = body.hours ? new Date(Date.now() + body.hours * 3600_000) : null;
    const last = await db.one<{ actor_name: string; ip_hash: string | null }>(
      "SELECT actor_name, ip_hash FROM board_changes WHERE board_id = $1 AND actor_key = $2 ORDER BY last_at DESC LIMIT 1",
      [id, body.actorKey],
    );
    const label = last?.actor_name ?? who;
    const ins = (type: string, subject: string, lbl: string) =>
      db.query("INSERT INTO bans (id, board_id, subject_type, subject, label, reason, created_by, until) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
        newId(), id, type, subject, lbl, body.reason, user.id, until,
      ]);
    await ins(kind === "u" ? "user" : "guest", who, label);
    // a guest can clear cookies: their address can be banned too (members are banned by account only)
    let ipHash: string | null = null;
    if (body.includeIp && kind === "g") {
      ipHash = last?.ip_hash ?? (await db.one<{ ip_hash: string | null }>("SELECT ip_hash FROM guests WHERE id = $1", [who]))?.ip_hash ?? null;
      if (ipHash) await ins("ip", ipHash, `${label} の接続元`);
    }
    sync.closeConnections(id, (ctx) => ctx.actorKey === body.actorKey || (!!ipHash && !ctx.userId && ctx.ipHash === ipHash));
    return { ok: true, ipBanned: !!ipHash };
  });

  app.delete("/api/boards/:id/bans/:banId", async (req) => {
    const { id, banId } = parse(idParam.extend({ banId: z.string().min(1).max(64) }), req.params);
    await moderator(req, id);
    await db.query("DELETE FROM bans WHERE id = $1 AND board_id = $2", [banId, id]);
    return { ok: true };
  });

  // ---- reports ----

  app.post("/api/boards/:id/reports", async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ widgetId: z.string().max(64).optional(), messageId: z.string().max(64).optional(), reason: z.string().trim().min(1).max(500) }).refine((b) => b.widgetId || b.messageId, "対象がありません"),
      req.body,
    );
    if (!(await boardAccess(db, id, req.user?.id ?? null))) fail(404, "not_found");
    const who = req.user ? `u:${req.user.id}` : req.guest ? `g:${req.guest.id}` : `ip:${secrets.ipHash(req.ip)}`;
    if (!reporting.take(who)) fail(429, "too_many_reports", "通報が多すぎます。しばらく待ってください");
    await db.query(
      "INSERT INTO reports (id, board_id, widget_id, message_id, reporter_key, reporter_name, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [newId(), id, body.widgetId ?? null, body.messageId ?? null, who, req.user?.displayName ?? req.guest?.displayName ?? "閲覧者", body.reason],
    );
    return { ok: true };
  });

  app.get("/api/boards/:id/reports", async (req) => {
    const { id } = parse(idParam, req.params);
    await moderator(req, id);
    return { reports: await listReports(db, id) };
  });

  app.patch("/api/reports/:reportId", async (req) => {
    const user = requireUser(req);
    const { reportId } = parse(z.object({ reportId: z.string().min(1).max(64) }), req.params);
    const { status } = parse(z.object({ status: z.enum(["resolved", "dismissed", "open"]) }), req.body);
    const r = await db.one<{ board_id: string }>("SELECT board_id FROM reports WHERE id = $1", [reportId]);
    if (!r) fail(404, "not_found");
    await moderator(req, r!.board_id);
    await db.query("UPDATE reports SET status = $2, resolved_by = $3, resolved_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END WHERE id = $1", [
      reportId, status, user.id,
    ]);
    return { ok: true };
  });
}

/** Reports with what they point at (widget text, chat message), newest first. boardId null = all boards (admins). */
export async function listReports(db: Db, boardId: string | null, status = "open") {
  const rows = await db.query<{
    id: string; board_id: string; board_title: string; widget_id: string | null; message_id: string | null;
    reporter_name: string; reason: string; status: string; created_at: Date; message_body: string | null; message_author: string | null;
  }>(
    `SELECT r.*, b.title AS board_title, m.body AS message_body, m.author_name AS message_author
       FROM reports r JOIN boards b ON b.id = r.board_id LEFT JOIN chat_messages m ON m.id = r.message_id
      WHERE ($1::text IS NULL OR r.board_id = $1) AND r.status = $2 AND b.deleted_at IS NULL
      ORDER BY r.created_at DESC LIMIT 200`,
    [boardId, status],
  );
  return rows.map((r) => ({
    id: r.id, boardId: r.board_id, boardTitle: r.board_title, widgetId: r.widget_id, messageId: r.message_id,
    message: r.message_body ? { body: r.message_body, author: r.message_author } : null,
    reporter: r.reporter_name, reason: r.reason, status: r.status, createdAt: r.created_at,
  }));
}
