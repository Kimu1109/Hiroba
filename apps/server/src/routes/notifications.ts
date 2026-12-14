/** The notification inbox (M6): mentions, replies (M11: sticky-note replies, D77) and checklist assignments. */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import { boardAccess } from "../access.ts";
import { parse, requireUser } from "../http.ts";

export function notificationRoutes(app: FastifyInstance, db: Db) {
  app.get("/api/notifications", async (req) => {
    const user = requireUser(req);
    const rows = await db.query<{ id: string; kind: string; board_id: string; title: string; thread_id: string; comment_id: string; actor_name: string; excerpt: string; subject: string; created_at: Date; read_at: Date | null }>(
      `SELECT n.id, n.kind, n.board_id, b.title, n.thread_id, n.comment_id, n.actor_name, n.excerpt, n.subject, n.created_at, n.read_at
         FROM notifications n JOIN boards b ON b.id = n.board_id AND b.deleted_at IS NULL
        WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 50`,
      [user.id],
    );
    // only boards they can still open
    const visible = [];
    const seen = new Map<string, boolean>();
    for (const r of rows) {
      if (!seen.has(r.board_id)) seen.set(r.board_id, !!(await boardAccess(db, r.board_id, user.id)));
      if (seen.get(r.board_id)) visible.push(r);
    }
    const unread = await db.one<{ n: string }>("SELECT count(*)::text AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL", [user.id]);
    return {
      unread: Number(unread?.n ?? 0),
      notifications: visible.map((r) => ({
        id: r.id,
        kind: r.kind,
        boardId: r.board_id,
        boardTitle: r.title,
        threadId: r.thread_id,
        /** the reply (sticky_* kinds, M11) or the checklist item (assigned) */
        itemId: r.comment_id,
        /** what was replied to (sticky_target / sticky_watch) */
        subject: r.subject,
        actor: r.actor_name,
        excerpt: r.excerpt,
        createdAt: r.created_at,
        read: !!r.read_at,
      })),
    };
  });

  /** Mark some (ids) or all as read. */
  app.post("/api/notifications/read", async (req) => {
    const user = requireUser(req);
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1).max(64)).max(100).optional() }), req.body ?? {});
    if (ids) await db.query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2) AND read_at IS NULL", [user.id, ids]);
    else await db.query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL", [user.id]);
    return { ok: true };
  });
}
