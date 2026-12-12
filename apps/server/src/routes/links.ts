/**
 * Links between boards (M7, D53).
 *   GET /api/board-links?ids=a,b      where each linked board opens for you (null: not for you)
 *   GET /api/boards/:id/frames        a board's frames, to link to one of them
 *   GET /api/boards/:id/backlinks     boards (that you can open) whose buttons open this one
 *
 * A link shows its board's title only to people who may open that board; for
 * everyone else it is a broken link, with nothing about the board.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import * as Y from "yjs";
import { docFromState, getWidgetsMap, orderFrames, widgetToJSON, type WidgetData } from "@hiroba/shared";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { boardAccess, seesPublished, type Access, type BoardRow } from "../access.ts";
import { fail, parse } from "../http.ts";
import type { Secrets } from "../secrets.ts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const isPublic = (b: BoardRow) => (b.visibility === "public-view" || b.visibility === "public-edit") && !!b.slug;

export interface LinkTarget {
  title: string;
  /** where to go inside the app: members open the board, visitors its public page when it has one */
  path: string;
  /** the board has a public page (/s/<slug>) */
  public: boolean;
}

export function linkTarget(a: Access): LinkTarget {
  const b = a.board;
  const path = !a.member && isPublic(b) ? `/s/${b.slug}` : `/b/${b.id}`;
  return { title: b.title, path, public: isPublic(b) };
}

export function linkRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets) {
  /** access for whoever is asking, also refusing people banned from that board */
  async function accessFor(req: FastifyRequest, boardId: string): Promise<Access | null> {
    const a = await boardAccess(db, boardId, req.user?.id ?? null);
    if (!a) return null;
    if (a.role !== "owner" && (await sync.isBanned(boardId, { userId: req.user?.id ?? null, guestId: req.guest?.id ?? null, ipHash: secrets.ipHash(req.ip) }))) return null;
    return a;
  }

  app.get("/api/board-links", async (req) => {
    const { ids } = parse(z.object({ ids: z.string().max(100 * 65) }), req.query);
    const list = [...new Set(ids.split(",").filter((i) => ID.test(i)))].slice(0, 100);
    const links: Record<string, LinkTarget | null> = {};
    for (const id of list) {
      const a = await accessFor(req, id);
      links[id] = a ? linkTarget(a) : null;
    }
    return { links };
  });

  app.get("/api/boards/:id/frames", async (req) => {
    const { id } = parse(z.object({ id: z.string().regex(ID) }), req.params);
    const a = await accessFor(req, id);
    if (!a) fail(404, "not_found", "ボードが見つかりません");
    // draft mode: visitors see (and may link to) the published version only
    const state = seesPublished(a!) ? ((a!.board.published_state as Buffer | null) ?? new Uint8Array()) : await sync.currentState(id);
    const frames: WidgetData[] = [];
    getWidgetsMap(docFromState(state)).forEach((m, wid) => {
      if (m instanceof Y.Map && m.get("type") === "frame") frames.push(widgetToJSON(wid, m));
    });
    return { board: linkTarget(a!), frames: orderFrames(frames).map((f) => ({ id: f.id, title: String(f.props.title ?? "") })) };
  });

  app.get("/api/boards/:id/backlinks", async (req) => {
    const { id } = parse(z.object({ id: z.string().regex(ID) }), req.params);
    if (!(await accessFor(req, id))) fail(404, "not_found", "ボードが見つかりません");
    const rows = await db.query<{ from_board_id: string }>(
      `SELECT l.from_board_id FROM board_links l JOIN boards b ON b.id = l.from_board_id
        WHERE l.to_board_id = $1 AND b.deleted_at IS NULL ORDER BY b.updated_at DESC LIMIT 200`,
      [id],
    );
    const boards: (LinkTarget & { id: string })[] = [];
    for (const r of rows) {
      const a = await accessFor(req, r.from_board_id);
      if (a) boards.push({ id: r.from_board_id, ...linkTarget(a) });
      if (boards.length >= 50) break;
    }
    return { boards };
  });
}
