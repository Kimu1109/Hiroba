/**
 * Chat: one room per chat widget (room id = widget id, D5).
 * Read: anyone who can view the board. Post: logged-in users who can view it
 * (anonymous guests chatting comes with public-edit boards in M3).
 * New and deleted messages are pushed to everyone with the board open.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { boardAccess, mayParticipate } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";
import type { Secrets } from "../secrets.ts";

const params = z.object({ id: z.string().min(1).max(64), roomId: z.string().regex(/^[\w-]{1,64}$/) });

interface Row {
  id: string;
  user_id: string | null;
  guest_id: string | null;
  author_name: string;
  body: string;
  created_at: Date;
  [k: string]: unknown;
}
const toJson = (r: Row) => ({ id: r.id, userId: r.user_id ?? r.guest_id, author: r.author_name, body: r.body, createdAt: r.created_at });

export function chatRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets) {
  const posting = new RateLimiter(20, 10_000);

  app.get("/api/boards/:id/chat/:roomId", async (req) => {
    const { id, roomId } = parse(params, req.params);
    const q = parse(z.object({ before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
    if (!(await boardAccess(db, id, req.user?.id ?? null))) fail(404, "not_found");
    const rows = await db.query<Row>(
      `SELECT id, user_id, guest_id, author_name, body, created_at FROM chat_messages
        WHERE board_id = $1 AND room_id = $2 AND deleted_at IS NULL AND ($3::timestamptz IS NULL OR created_at < $3)
        ORDER BY created_at DESC LIMIT $4`,
      [id, roomId, q.before ?? null, q.limit + 1],
    );
    return { messages: rows.slice(0, q.limit).reverse().map(toJson), hasMore: rows.length > q.limit };
  });

  app.post("/api/boards/:id/chat/:roomId", async (req) => {
    const { id, roomId } = parse(params, req.params);
    const { body } = parse(z.object({ body: z.string().trim().min(1).max(2000) }), req.body);
    const a = await boardAccess(db, id, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    // guests chat on public-edit boards when the owner allows it (D16); everyone else needs a login
    if (!mayParticipate(a!, "chat", !!req.user)) fail(403, "forbidden", a!.member ? "閲覧者はチャットに書き込めません" : "このボードではゲストのチャットは許可されていません");
    const guest = a!.role === "guest" && !req.user ? req.guest : null;
    if (!req.user && !guest) fail(401, "login_required", "ログインすると書き込めます");
    const who = req.user ? `u:${req.user.id}` : `g:${guest!.id}`;
    if (await sync.isBanned(id, { userId: req.user?.id ?? null, guestId: guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })) fail(403, "banned", "このボードには書き込めません");
    if (!posting.take(who)) fail(429, "too_many_messages", "送信が多すぎます。少し待ってください");
    const [row] = await db.query<Row>(
      `INSERT INTO chat_messages (id, board_id, room_id, user_id, guest_id, author_name, body) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, guest_id, author_name, body, created_at`,
      [newId(), id, roomId, req.user?.id ?? null, guest?.id ?? null, req.user?.displayName ?? guest!.displayName, body],
    );
    const message = toJson(row!);
    sync.broadcast(id, { type: "chat", roomId, message });
    return { message };
  });

  app.delete("/api/boards/:id/chat/:roomId/:messageId", async (req) => {
    const { id, roomId, messageId } = parse(params.extend({ messageId: z.string().min(1).max(64) }), req.params);
    if (!req.user && !req.guest) fail(401, "login_required");
    const a = await boardAccess(db, id, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    // the author deletes their own message; the board owner (and instance admins) delete any
    const r = await db.query(
      `UPDATE chat_messages SET deleted_at = now()
        WHERE id = $1 AND board_id = $2 AND room_id = $3 AND deleted_at IS NULL AND (user_id = $4 OR guest_id = $5 OR $6)
        RETURNING id`,
      [messageId, id, roomId, req.user?.id ?? "", req.guest?.id ?? "", a!.role === "owner" || !!req.user?.isAdmin],
    );
    if (!r.length) fail(404, "not_found");
    sync.broadcast(id, { type: "chat-delete", roomId, id: messageId });
    return { ok: true };
  });
}
