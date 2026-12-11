/**
 * Speaker notes (M6): one text per frame, for the presenter view. Kept out of
 * the board document so visitors of a shared or public board never receive
 * them: only members (owner and invited people) read them, editors write.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";

const params = z.object({ id: z.string().min(1).max(64) });

export function noteRoutes(app: FastifyInstance, db: Db, sync: Sync) {
  async function member(boardId: string, userId: string, edit: boolean) {
    const a = await boardAccess(db, boardId, userId);
    if (!a || !a.member) fail(404, "not_found");
    if (edit && !atLeast(a!.role, "editor")) fail(403, "forbidden", "発表者メモを書けるのは編集者とオーナーです");
    return a!;
  }

  app.get("/api/boards/:id/notes", async (req) => {
    const user = requireUser(req);
    const { id } = parse(params, req.params);
    await member(id, user.id, false);
    const rows = await db.query<{ frame_id: string; notes: string }>("SELECT frame_id, notes FROM slide_notes WHERE board_id = $1", [id]);
    return { notes: Object.fromEntries(rows.map((r) => [r.frame_id, r.notes])) };
  });

  app.put("/api/boards/:id/notes/:frameId", async (req) => {
    const user = requireUser(req);
    const { id, frameId } = parse(params.extend({ frameId: z.string().min(1).max(64) }), req.params);
    const { notes } = parse(z.object({ notes: z.string().max(5000) }), req.body);
    await member(id, user.id, true);
    if (notes.trim()) {
      await db.query(
        `INSERT INTO slide_notes (board_id, frame_id, notes, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (board_id, frame_id) DO UPDATE SET notes = $3, updated_by = $4, updated_at = now()`,
        [id, frameId, notes, user.id],
      );
    } else await db.query("DELETE FROM slide_notes WHERE board_id = $1 AND frame_id = $2", [id, frameId]);
    // members with the board open refresh (visitors ignore it: they cannot read notes)
    sync.broadcast(id, { type: "notes" });
    return { ok: true };
  });
}
