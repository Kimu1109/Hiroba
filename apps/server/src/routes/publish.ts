/**
 * Draft / publish mode for public pages (D11, M4).
 *
 * live  (default): visitors see every edit as it happens.
 * draft: visitors (anyone who is not the owner or an invited member) see the
 *        version last published with "公開する"; members keep working on the
 *        live board. Switching to draft publishes the current state at once,
 *        so the page never goes blank.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, replyPolicyOf, type BoardRow } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";
import type { Secrets } from "../secrets.ts";
import { boardJson } from "./boards.ts";
import { dropReplies } from "../reply-copies.ts";
import { docFromState } from "@hiroba/shared";
import * as Y from "yjs";

const idParam = z.object({ id: z.string().min(1).max(64) });

export function publishRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets) {
  async function publish(boardId: string, userId: string) {
    let state = await sync.currentState(boardId);
    // replies hidden from visitors (D75): left out of the published version itself
    const row = await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1", [boardId]);
    if (row && replyPolicyOf(row).hideInPublic) {
      const doc = docFromState(state);
      dropReplies(doc);
      state = Y.encodeStateAsUpdate(doc);
    }
    const [b] = await db.query<BoardRow>(
      "UPDATE boards SET published_state = $2, published_at = now(), published_by = $3 WHERE id = $1 RETURNING *",
      [boardId, Buffer.from(state), userId],
    );
    sync.broadcast(boardId, { type: "published" });
    return b!;
  }

  app.put("/api/boards/:id/publish-mode", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { mode } = parse(z.object({ mode: z.enum(["live", "draft"]) }), req.body);
    const a = await boardAccess(db, id, user.id);
    if (!a) fail(404, "not_found");
    if (a!.role !== "owner") fail(403, "forbidden", "公開のしかたを変えられるのはオーナーです");
    if (mode === "draft" && a!.board.visibility === "public-edit") fail(400, "public_edit", "「公開・誰でも編集」のボードは下書きモードにできません");
    if (mode === "draft" && a!.board.publish_mode !== "draft") await publish(id, user.id);
    const [b] = await db.query<BoardRow>("UPDATE boards SET publish_mode = $2 WHERE id = $1 RETURNING *", [id, mode]);
    // visitors connected to the live board must now get the published copy (or, back to live, may connect)
    if (mode === "draft") sync.closeConnections(id, (ctx) => !ctx.member);
    return { board: boardJson(b!, "owner") };
  });

  app.post("/api/boards/:id/publish", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const a = await boardAccess(db, id, user.id);
    if (!a) fail(404, "not_found");
    if (!a!.member || !atLeast(a!.role, "editor")) fail(403, "forbidden", "公開できるのは編集者とオーナーです");
    if (a!.board.publish_mode !== "draft") fail(400, "live", "ライブのボードは編集がそのまま公開されています");
    return { board: boardJson(await publish(id, user.id), a!.role) };
  });

  /** The published document (Yjs update), for visitors of a board in draft mode. */
  app.get("/api/boards/:id/published", async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const a = await boardAccess(db, id, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    if (a!.role !== "owner" && (await sync.isBanned(id, { userId: req.user?.id ?? null, guestId: req.guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })))
      fail(403, "banned", "このボードには参加できません");
    const state = a!.board.published_state as Buffer | null;
    if (!state) fail(404, "not_published", "まだ公開されていません");
    return reply.header("Content-Type", "application/octet-stream").send(state);
  });
}
