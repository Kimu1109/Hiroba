/**
 * Starting points for new boards (M4): built-in templates (shared/templates.ts),
 * boards their owners offer to everyone on the instance, and duplicates.
 * A new board is always private and owned by whoever made it. Only the
 * document and its images are copied: chat, calendar events, members and
 * history stay with the original.
 */
import type { FastifyInstance } from "fastify";
import * as Y from "yjs";
import { z } from "zod";
import { applyTemplate, docFromState, getMetaMap, getWidgetsMap, restoreInto, TEMPLATE_LIST } from "@hiroba/shared";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, type BoardRow } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";
import { newId } from "../ids.ts";
import { boardJson } from "./boards.ts";
import { adoptReplies, adoptRows, dropReplies, widgetsOf } from "../reply-copies.ts";

const title = z.string().trim().min(1).max(120);
const idParam = z.object({ id: z.string().min(1).max(64) });

export function templateRoutes(app: FastifyInstance, db: Db, sync: Sync) {
  /** Make a new private board holding `doc`; images it shows are linked to it. */
  async function createBoard(ownerId: string, boardTitle: string, doc: Y.Doc, assetsFrom?: string, members?: Y.Doc) {
    const id = newId();
    // replies come along as imported (M11, D74): the author keeps only the name
    const all = widgetsOf(doc, ...(members ? [members] : []));
    const adopted = adoptReplies(doc);
    const adoptedMembers = members ? adoptReplies(members) : [];
    for (const r of [...adopted, ...adoptedMembers]) all.set(r.id, r);
    const state = Y.encodeStateAsUpdate(doc);
    const b = await db.tx(async (q) => {
      const [row] = await q.query<BoardRow>("INSERT INTO boards (id, owner_id, title) VALUES ($1, $2, $3) RETURNING *", [id, ownerId, boardTitle]);
      await q.query("INSERT INTO board_docs (board_id, state, updated_at) VALUES ($1, $2, now())", [id, Buffer.from(state)]);
      if (members && adoptedMembers.length) await q.query("INSERT INTO board_member_docs (board_id, state, updated_at) VALUES ($1, $2, now())", [id, Buffer.from(Y.encodeStateAsUpdate(members))]);
      await adoptRows(q, id, adopted, "board", all);
      await adoptRows(q, id, adoptedMembers, "members", all);
      if (assetsFrom) await q.query("INSERT INTO board_assets (board_id, hash) SELECT $1, hash FROM board_assets WHERE board_id = $2 ON CONFLICT DO NOTHING", [id, assetsFrom]);
      return row!;
    });
    return boardJson(b, "owner");
  }

  /** A clean copy of a board's current document (no edit history). */
  async function copyDoc(boardId: string, members = false) {
    const src = members ? await sync.membersDoc(boardId) : docFromState(await sync.currentState(boardId));
    const doc = new Y.Doc();
    getWidgetsMap(doc);
    getMetaMap(doc);
    restoreInto(doc, src);
    return doc;
  }

  app.get("/api/templates", async (req) => {
    requireUser(req);
    const shared = await db.query<{ id: string; title: string; template_description: string; owner_name: string }>(
      `SELECT b.id, b.title, b.template_description, u.display_name AS owner_name FROM boards b JOIN users u ON u.id = b.owner_id
        WHERE b.template_at IS NOT NULL AND b.deleted_at IS NULL ORDER BY b.template_at DESC LIMIT 100`,
    );
    return {
      builtin: TEMPLATE_LIST,
      shared: shared.map((s) => ({ id: s.id, title: s.title, description: s.template_description, ownerName: s.owner_name })),
    };
  });

  app.post("/api/boards/from-template", async (req) => {
    const user = requireUser(req);
    const body = parse(z.object({ template: z.string().min(1).max(80), title: title.optional() }), req.body);
    const builtin = TEMPLATE_LIST.find((t) => t.id === body.template);
    if (builtin) {
      const doc = new Y.Doc();
      applyTemplate(doc, builtin.id, user.id);
      return { board: await createBoard(user.id, body.title ?? builtin.name, doc) };
    }
    // a board offered as a template (whatever its visibility: its owner chose to share the layout)
    const src = await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND template_at IS NOT NULL AND deleted_at IS NULL", [body.template]);
    if (!src) fail(404, "not_found", "テンプレートが見つかりません");
    // replies only when the template's owner chose to include them (never members-only ones, D74)
    const doc = await copyDoc(src!.id);
    if (!src!.template_replies) dropReplies(doc);
    return { board: await createBoard(user.id, body.title ?? src!.title, doc, src!.id) };
  });

  app.post("/api/boards/:id/duplicate", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const a = await boardAccess(db, id, user.id);
    if (!a) fail(404, "not_found");
    if (!atLeast(a!.role, "editor")) fail(403, "forbidden", "複製できるのは編集者とオーナーです");
    // a duplicate takes everything, members-only replies included (D74)
    return { board: await createBoard(user.id, `${a!.board.title} のコピー`.slice(0, 120), await copyDoc(id), id, a!.member ? await copyDoc(id, true) : undefined) };
  });

  app.put("/api/boards/:id/template", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ shared: z.boolean(), description: z.string().trim().max(300).default(""), includeReplies: z.boolean().default(false) }), req.body);
    const a = await boardAccess(db, id, user.id);
    if (!a) fail(404, "not_found");
    if (a!.role !== "owner" && !user.isAdmin) fail(403, "forbidden", "テンプレートにできるのはオーナーです");
    await db.query(
      "UPDATE boards SET template_at = CASE WHEN $2 THEN COALESCE(template_at, now()) ELSE NULL END, template_description = $3, template_replies = $4 WHERE id = $1",
      [id, body.shared, body.shared ? body.description : "", body.shared && body.includeReplies],
    );
    return { ok: true };
  });

  app.get("/api/boards/:id/template", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const a = await boardAccess(db, id, user.id);
    if (!a || (a.role !== "owner" && !user.isAdmin)) fail(404, "not_found");
    const r = await db.one<{ template_at: Date | null; template_description: string; template_replies: boolean }>("SELECT template_at, template_description, template_replies FROM boards WHERE id = $1", [id]);
    return { shared: !!r?.template_at, description: r?.template_description ?? "", includeReplies: !!r?.template_replies };
  });
}
