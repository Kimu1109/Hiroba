import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, type BoardRole } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";

const idParam = z.object({ id: z.string().min(1).max(64) });

export function historyRoutes(app: FastifyInstance, db: Db, sync: Sync) {
  async function access(boardId: string, userId: string, min: BoardRole) {
    const a = await boardAccess(db, boardId, userId);
    if (!a) fail(404, "not_found");
    if (!atLeast(a!.role, min)) fail(403, "forbidden", "この操作の権限がありません");
    return a!;
  }

  app.get("/api/boards/:id/snapshots", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await access(id, user.id, "editor");
    const rows = await db.query<{ id: string; label: string | null; widget_count: number; created_at: Date; author: string | null }>(
      `SELECT s.id, s.label, s.widget_count, s.created_at, u.display_name AS author
         FROM board_snapshots s LEFT JOIN users u ON u.id = s.created_by
        WHERE s.board_id = $1 AND s.kind <> 'baseline' ORDER BY s.created_at DESC LIMIT 200`,
      [id],
    );
    return {
      snapshots: rows.map((r) => ({ id: r.id, label: r.label, widgetCount: r.widget_count, createdAt: r.created_at, author: r.author })),
    };
  });

  app.post("/api/boards/:id/snapshots", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { label } = parse(z.object({ label: z.string().trim().min(1).max(100) }), req.body);
    await access(id, user.id, "editor");
    return { snapshot: { id: await sync.snapshotNow(id, label, user.id, "manual") } };
  });

  app.post("/api/boards/:id/snapshots/:sid/restore", async (req) => {
    const user = requireUser(req);
    const { id, sid } = parse(idParam.extend({ sid: z.string().min(1).max(64) }), req.params);
    await access(id, user.id, "owner");
    const r = await sync.restore(id, sid, user.id);
    if (!r) fail(404, "not_found", "スナップショットが見つかりません");
    return { restored: r };
  });
}
