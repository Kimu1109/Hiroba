/**
 * Board export / import (D30): one zip per board.
 *
 *   manifest.json   { format: "hiroba-board", version: 1, title, guestPolicy, exportedAt }
 *   board.yjs       the Yjs document (widgets, rich text, meta)
 *   chat.json       chat messages: [{ room, author, body, at }]
 *   calendar.json   calendar events: [{ calendar, title, start, end, allDay, note }]
 *   images/<hash>.<ext>  every image the board shows (re-encoded originals)
 *
 * Import always creates a new private board owned by the importer. Everything
 * is checked as if typed in by hand: each widget must pass the shared schema
 * (bad ones are skipped and counted), images go through the normal upload
 * pipeline (and get new hashes, so image widgets are re-pointed), chat keeps
 * the author names but no accounts, external calendar links are dropped.
 */
import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { z } from "zod";
import { boardLinksOf, boardOutline, cleanStyle, renderSiteIndex, renderStaticSite, type StaticEvent, type StaticFont, checkWidgetSchema, DEFAULT_GUEST_POLICY, docFromState, type GuestPolicy, getMetaMap, getWidgetsMap, LIMITS, widgetToJSON } from "@hiroba/shared";
import { cloneWidgetMap } from "@hiroba/shared";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, replyPolicyOf, type BoardRow } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";
import { newId } from "../ids.ts";
import { assetDir, ingestImage } from "./assets.ts";
import { fontsForPage } from "../static-fonts.ts";
import { pollTallies } from "./together.ts";
import { adoptReplies, adoptRows, dropReplies, replyImages, widgetsOf } from "../reply-copies.ts";

const FORMAT = "hiroba-board";
const VERSION = 1;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
const ASSET_SRC = /^\/assets\/([0-9a-f]{64})$/;
/** boards in one static site (D70) */
const SITE_MAX_BOARDS = 50;

const manifestSchema = z.object({
  format: z.literal(FORMAT),
  version: z.number().int().min(1).max(VERSION),
  title: z.string().trim().min(1).max(200),
  guestPolicy: z.record(z.string(), z.unknown()).nullable().optional(),
  /** a template file (M7, D54): the board is offered as a template when installed */
  template: z
    .object({
      id: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/).optional(),
      description: z.string().trim().max(300).default(""),
      version: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
    })
    .optional(),
});
export type ArchiveManifest = z.infer<typeof manifestSchema>;

/** Where an installed template came from (M7): a catalog entry or a URL, for update checks. */
export interface TemplateSource {
  id: string | null;
  version: string | null;
  url: string | null;
  sha256: string | null;
  description: string;
}
const chatSchema = z
  .array(z.object({ room: z.string().min(1).max(64), author: z.string().trim().min(1).max(60), body: z.string().min(1).max(2000), at: z.string().datetime({ offset: true }) }))
  .max(200_000);
const calendarSchema = z
  .array(
    z.object({
      calendar: z.string().min(1).max(64),
      title: z.string().trim().min(1).max(200),
      start: z.string().datetime({ offset: true }),
      end: z.string().datetime({ offset: true }),
      allDay: z.boolean(),
      note: z.string().max(2000),
    }),
  )
  .max(100_000);

export function transferRoutes(app: FastifyInstance, db: Db, sync: Sync, config: Config) {
  // ---- export (owner only: it contains every chat message) ----
  app.get("/api/boards/:id/export", async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const a = await boardAccess(db, id, user.id);
    if (!a || a.board.deleted_at) fail(404, "not_found");
    if (a!.role !== "owner" && !user.isAdmin) fail(403, "forbidden", "書き出せるのはオーナーだけです");
    const board = a!.board as BoardRow;
    const zip = await buildArchive(board, { chat: true });
    const name = `${board.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 80) || "board"}.hiroba.zip`;
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="board.hiroba.zip"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .send(Buffer.from(zip));
  });

  /**
   * The board as an archive. With chat: everything (the owner's export). Without:
   * a template file, only the layout and its images, with `template` in the manifest.
   */
  async function buildArchive(board: BoardRow, o: { chat: true } | { chat: false; template: NonNullable<ArchiveManifest["template"]> }): Promise<Uint8Array> {
    const id = board.id;
    let state = await sync.currentState(id);
    const doc = docFromState(state);
    // a template file carries replies only when its owner chose so (D74); members-only ones never
    if (!o.chat && !board.template_replies) {
      dropReplies(doc);
      state = Y.encodeStateAsUpdate(doc);
    }
    const members = o.chat ? await sync.membersDoc(id) : null;
    const hashes = new Set<string>([...replyImages(doc), ...(members ? replyImages(members) : [])]);
    getWidgetsMap(doc).forEach((m) => {
      if (m instanceof Y.Map && m.get("type") === "image") {
        const src = (m.get("props") as { src?: string } | undefined)?.src ?? "";
        const h = ASSET_SRC.exec(src)?.[1];
        if (h) hashes.add(h);
      }
    });

    const files: Zippable = {};
    files["manifest.json"] = strToU8(
      JSON.stringify(
        o.chat
          ? { format: FORMAT, version: VERSION, title: board.title, guestPolicy: board.guest_policy ?? null, exportedAt: new Date().toISOString(), app: "Hiroba" }
          : { format: FORMAT, version: VERSION, title: board.title, template: o.template, exportedAt: new Date().toISOString(), app: "Hiroba" },
        null,
        2,
      ),
    );
    files["board.yjs"] = [state, { level: 6 }];
    // members-only replies (D78), with the owner's export
    if (members && getWidgetsMap(members).size) files["members.yjs"] = [Y.encodeStateAsUpdate(members), { level: 6 }];
    if (o.chat) {
    const chat = await db.query<{ room_id: string; author_name: string; body: string; created_at: Date }>(
      "SELECT room_id, author_name, body, created_at FROM chat_messages WHERE board_id = $1 AND deleted_at IS NULL ORDER BY created_at",
      [id],
    );
    files["chat.json"] = strToU8(JSON.stringify(chat.map((c) => ({ room: c.room_id, author: c.author_name, body: c.body, at: c.created_at.toISOString() }))));
    const events = await db.query<{ calendar_id: string; title: string; starts_at: Date; ends_at: Date; all_day: boolean; note: string }>(
      "SELECT calendar_id, title, starts_at, ends_at, all_day, note FROM calendar_events WHERE board_id = $1 AND deleted_at IS NULL ORDER BY starts_at",
      [id],
    );
    files["calendar.json"] = strToU8(
      JSON.stringify(events.map((e) => ({ calendar: e.calendar_id, title: e.title, start: e.starts_at.toISOString(), end: e.ends_at.toISOString(), allDay: e.all_day, note: e.note }))),
    );
    }

    if (hashes.size) {
      const rows = await db.query<{ hash: string; mime: string }>("SELECT hash, mime FROM assets WHERE hash = ANY($1)", [[...hashes]]);
      for (const r of rows) {
        const buf = await readFile(join(assetDir(config, r.hash), "orig")).catch(() => null);
        if (buf) files[`images/${r.hash}.${EXT[r.mime] ?? "bin"}`] = [buf, { level: 0 }]; // already compressed
      }
    }

    // (the zip carries the time each file was added: the same board zipped twice differs)
    return zipSync(files);
  }

  // ---- static site (M4): one HTML page + images, to host anywhere ----

  /** What visitors of a board's public page see: the published version in draft mode. */
  const visitorState = async (board: BoardRow) =>
    board.publish_mode === "draft" && board.published_state ? (board.published_state as Buffer) : await sync.currentState(board.id);

  /** The public pages of some boards: id → slug. */
  async function publicSlugs(ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await db.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM boards WHERE id = ANY($1) AND deleted_at IS NULL AND slug IS NOT NULL AND visibility IN ('public-view', 'public-edit')",
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r.slug]));
  }

  /** One board as a static page. */
  async function renderBoardPage(
    board: BoardRow,
    layout: "article" | "canvas",
    o: { boardHref: (t: { boardId: string; widgetId?: string }) => string | null; imagePath: (hash: string) => string; home?: { href: string; name: string } },
  ) {
    const doc = docFromState(await visitorState(board));
    // upcoming events (90 days), shown as visitors would see them
    const rows = await db.query<{ calendar_id: string; title: string; starts_at: Date; ends_at: Date; all_day: boolean; privacy_mode: string | null; color: string | null }>(
      `SELECT e.calendar_id, e.title, e.starts_at, e.ends_at, e.all_day, l.privacy_mode, COALESCE(e.color, l.color) AS color FROM calendar_events e LEFT JOIN calendar_links l ON l.id = e.link_id
        WHERE e.board_id = $1 AND e.deleted_at IS NULL AND e.ends_at > now() AND e.starts_at < now() + interval '90 days' ORDER BY e.starts_at LIMIT 500`,
      [board.id],
    );
    const events = new Map<string, StaticEvent[]>();
    for (const r of rows) {
      const list = events.get(r.calendar_id) ?? events.set(r.calendar_id, []).get(r.calendar_id)!;
      if (list.length < 30) list.push({ title: r.privacy_mode === "busy" ? "予定あり" : r.title, startsAt: r.starts_at, endsAt: r.ends_at, allDay: r.all_day, color: r.color });
    }
    const outline = boardOutline(doc);
    const text = outline.sections.flatMap((s) => [s.title, ...s.texts]).join(" ").replace(/\s+/g, " ").trim();
    const polls = await pollTallies(db, board.id, [...getWidgetsMap(doc).entries()].map(([wid, m]) => widgetToJSON(wid, m)));
    const description = text.length > 160 ? `${text.slice(0, 157)}…` : text;
    const site = renderStaticSite(doc, {
      polls,
      title: board.title,
      description,
      imagePath: (src) => o.imagePath(src.slice("/assets/".length)),
      events,
      embedHosts: config.embedHosts,
      generatedAt: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
      boardHref: o.boardHref,
      boardId: board.id,
      home: o.home,
      layout,
      replies: !replyPolicyOf(board).hideInPublic,
    });
    return { ...site, description, links: boardLinksOf(doc, board.id) };
  }

  /** Copy a page's images (the 1024px versions) into the zip under `dir`. */
  async function addImages(files: Zippable, srcs: Iterable<string>, dir: string) {
    for (const src of srcs) {
      const hash = src.slice("/assets/".length);
      if (files[`${dir}${hash}.webp`]) continue;
      const buf = await readFile(join(assetDir(config, hash), "1024.webp")).catch(() => null);
      if (buf) files[`${dir}${hash}.webp`] = [buf, { level: 0 }];
    }
  }

  const zipName = (title: string, suffix: string) => `${title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 80) || "site"}-${suffix}.zip`;
  const sendZip = (reply: import("fastify").FastifyReply, files: Zippable, name: string) =>
    reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="site.zip"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .send(Buffer.from(zipSync(files)));

  async function editableBoard(req: import("fastify").FastifyRequest, id: string) {
    const user = requireUser(req);
    const a = await boardAccess(db, id, user.id);
    if (!a) fail(404, "not_found");
    if (!a!.member || !atLeast(a!.role, "editor")) fail(403, "forbidden", "静的サイトを書き出せるのは編集者とオーナーです");
    return { user, board: a!.board as BoardRow };
  }

  app.get("/api/boards/:id/static", async (req, reply) => {
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    // article: frames one below another (M4); canvas: the whole board to pan and zoom (M7)
    const { layout } = parse(z.object({ layout: z.enum(["article", "canvas"]).default("article") }), req.query);
    const { board } = await editableBoard(req, id);
    // buttons and text links to other boards link to those boards' public pages (others are left without a link)
    const doc = docFromState(await visitorState(board));
    const publicPages = await publicSlugs(boardLinksOf(doc, id));
    const site = await renderBoardPage(board, layout, {
      boardHref: (t) => {
        const slug = publicPages.get(t.boardId);
        return slug ? `${config.publicUrl}/s/${slug}${t.widgetId ? `#w=${encodeURIComponent(t.widgetId)}` : ""}` : null;
      },
      imagePath: (hash) => `images/${hash}.webp`,
    });
    // the fonts the page uses, only the slices with characters on the page (D58)
    const fonts = await fontsForPage(config.webDist, site.html, site.fonts);
    const html = site.html.replace("<!--hiroba-fonts-->", fonts.files.size ? '<link rel="stylesheet" href="fonts/fonts.css">' : "");
    const files: Zippable = { "index.html": strToU8(html) };
    if (fonts.files.size) {
      files["fonts/fonts.css"] = strToU8(fonts.css);
      for (const [name, buf] of fonts.files) files[`fonts/${name}`] = [buf, { level: 0 }];
    }
    await addImages(files, site.images, "images/");
    return sendZip(reply, files, zipName(board.title, layout === "canvas" ? "canvas" : "site"));
  });

  // ---- a site of several boards (M10, D70) ----

  /**
   * The boards a site starting here may hold: every board reachable through links (buttons and text links),
   * nearest first, with whether it can go in (it has a public page and the exporter may open it).
   */
  async function siteCandidates(startId: string, userId: string) {
    const out: { id: string; title: string; slug: string | null; depth: number; ok: boolean; reason?: "not_public" | "no_access" }[] = [];
    const seen = new Set<string>([startId]);
    let frontier = [startId];
    for (let depth = 0; frontier.length && out.length < 200; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        const a = await boardAccess(db, id, userId);
        const b = a?.board as BoardRow | undefined;
        if (!a || !b) {
          if (id !== startId) out.push({ id, title: "", slug: null, depth, ok: false, reason: "no_access" });
          continue;
        }
        const isPublic = (b.visibility === "public-view" || b.visibility === "public-edit") && !!b.slug;
        if (id === startId) out.push({ id, title: b.title, slug: b.slug ?? null, depth, ok: true });
        else out.push({ id, title: b.title, slug: b.slug ?? null, depth, ok: isPublic, ...(isPublic ? {} : { reason: "not_public" as const }) });
        // only boards in the site lead further (a private board's links are not followed)
        if (id !== startId && !isPublic) continue;
        const links = await db.query<{ to_board_id: string }>(
          "SELECT l.to_board_id FROM board_links l JOIN boards t ON t.id = l.to_board_id AND t.deleted_at IS NULL WHERE l.from_board_id = $1 ORDER BY t.title",
          [id],
        );
        for (const l of links) if (!seen.has(l.to_board_id)) seen.add(l.to_board_id) && next.push(l.to_board_id);
      }
      frontier = next;
    }
    return out;
  }

  app.get("/api/boards/:id/site-boards", async (req) => {
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const { user } = await editableBoard(req, id);
    const boards = await siteCandidates(id, user.id);
    // titles of boards one cannot open are never shown
    return { boards: boards.map((b) => (b.reason === "no_access" ? { id: b.id, title: "", depth: b.depth, ok: false, reason: b.reason } : b)), max: SITE_MAX_BOARDS };
  });

  app.post("/api/boards/:id/static-site", async (req, reply) => {
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const body = parse(
      z.object({ boards: z.array(z.string().min(1).max(64)).max(SITE_MAX_BOARDS), layout: z.enum(["article", "canvas"]).default("canvas"), name: z.string().trim().max(100).optional() }),
      req.body,
    );
    const { user, board: start } = await editableBoard(req, id);
    const candidates = await siteCandidates(id, user.id);
    const allowed = new Map(candidates.filter((c) => c.ok).map((c) => [c.id, c]));
    // the starting board always leads; the others in the order of the list
    const chosen = [id, ...body.boards.filter((b) => b !== id && allowed.has(b))];
    const rows = new Map<string, BoardRow>();
    for (const bid of chosen) {
      const a = await boardAccess(db, bid, user.id);
      if (a) rows.set(bid, a.board as BoardRow);
    }
    // each board's folder: its public page's address, or its id for the starting board without one
    const folder = new Map<string, string>();
    for (const [bid, b] of rows) {
      let name = (b.slug ?? bid).replace(/[^A-Za-z0-9_-]/g, "_") || bid;
      while ([...folder.values()].includes(name)) name = `${name}_`;
      folder.set(bid, name);
    }
    const linkedElsewhere = new Set<string>();
    const pages: { id: string; html: string; images: string[]; fonts: StaticFont[]; description: string }[] = [];
    let outside = new Map<string, string>();
    // links out of the site go to public pages: find them all first
    for (const [, b] of rows) for (const l of boardLinksOf(docFromState(await visitorState(b)), b.id)) if (!rows.has(l)) linkedElsewhere.add(l);
    outside = await publicSlugs([...linkedElsewhere]);
    const siteName = body.name || start.title;
    for (const [bid, b] of rows) {
      const page = await renderBoardPage(b, body.layout, {
        boardHref: (t) => {
          const f = folder.get(t.boardId);
          if (f) return `../${f}/index.html${t.widgetId ? (body.layout === "canvas" ? `#w=${t.widgetId}` : `#s-${t.widgetId}`) : ""}`;
          const slug = outside.get(t.boardId);
          return slug ? `${config.publicUrl}/s/${slug}${t.widgetId ? `#w=${encodeURIComponent(t.widgetId)}` : ""}` : null;
        },
        imagePath: (hash) => `../images/${hash}.webp`,
        home: { href: "../index.html", name: siteName },
      });
      pages.push({ id: bid, html: page.html, images: page.images, fonts: page.fonts, description: page.description });
    }
    // fonts: one set for the whole site, with the characters of every page
    const used = new Map<string, StaticFont>();
    for (const p of pages) for (const f of p.fonts) used.set(`${f.kind}|${f.bold}`, { kind: f.kind, bold: used.get(`${f.kind}|true`)?.bold || f.bold });
    const fonts = await fontsForPage(config.webDist, pages.map((p) => p.html).join("\n"), [...used.values()]);
    const files: Zippable = {
      "index.html": strToU8(
        renderSiteIndex({
          name: siteName,
          boards: pages.map((p) => ({ slug: folder.get(p.id)!, title: rows.get(p.id)!.title, description: p.description })),
          generatedAt: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
        }),
      ),
    };
    for (const p of pages) {
      files[`${folder.get(p.id)}/index.html`] = strToU8(p.html.replace("<!--hiroba-fonts-->", fonts.files.size ? '<link rel="stylesheet" href="../fonts/fonts.css">' : ""));
      await addImages(files, p.images, "images/");
    }
    if (fonts.files.size) {
      files["fonts/fonts.css"] = strToU8(fonts.css);
      for (const [name, buf] of fonts.files) files[`fonts/${name}`] = [buf, { level: 0 }];
    }
    const size = Object.values(files).reduce((n, f) => n + (Array.isArray(f) ? (f[0] as Uint8Array).length : (f as Uint8Array).length), 0);
    if (size > config.maxImportMb * 1024 * 1024) fail(413, "too_large", "サイトが大きすぎます。入れるボードを減らしてください");
    return sendZip(reply, files, zipName(siteName, "site"));
  });

  // ---- import ----
  app.post("/api/boards/import", async (req) => {
    const user = requireUser(req);
    const maxBytes = config.maxImportMb * 1024 * 1024;
    const file = await req.file({ limits: { fileSize: maxBytes } });
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", `読み込めるファイルは ${config.maxImportMb}MB までです`));
    const { manifest: _manifest, ...result } = await importArchive(new Uint8Array(buf), user.id, null);
    void _manifest;
    return result;
  });

  /**
   * Make a new private board of the archive's owner-to-be. With `template` (an
   * admin installing a template file, M7) the board is offered as a template,
   * and chat and calendar events are not brought in.
   */
  async function importArchive(buf: Uint8Array, userId: string, template: TemplateSource | null) {
    const user = { id: userId };

    // unpack only the names we know, refusing oversized entries before inflating them
    const caps = (name: string): number | null => {
      if (name === "manifest.json") return 64 * 1024;
      if (name === "board.yjs" || name === "members.yjs") return 64 * 1024 * 1024;
      if (name === "chat.json" || name === "calendar.json") return 64 * 1024 * 1024;
      if (/^images\/[0-9a-f]{64}\.(png|jpg|jpeg|gif|webp|avif|bin)$/.test(name)) return config.maxUploadMb * 1024 * 1024;
      return null;
    };
    let total = 0;
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(buf, {
        filter: (f) => {
          const cap = caps(f.name);
          if (cap === null) return false;
          if (f.originalSize > cap) throw new Error(`${f.name} is too large`);
          total += f.originalSize;
          if (total > 512 * 1024 * 1024) throw new Error("archive too large");
          return true;
        },
      });
    } catch {
      return fail(400, "bad_archive", "Hiroba の書き出しファイル (.zip) ではないか、壊れています");
    }
    for (const [name, data] of Object.entries(entries)) if (data.length > caps(name)!) fail(400, "bad_archive", "ファイルが大きすぎます");
    if (!entries["manifest.json"] || !entries["board.yjs"]) fail(400, "bad_archive", "Hiroba の書き出しファイル (.zip) ではありません");

    const json = (name: string) => {
      try {
        return entries[name] ? JSON.parse(strFromU8(entries[name]!)) : undefined;
      } catch {
        return fail(400, "bad_archive", `${name} が壊れています`);
      }
    };
    const mres = manifestSchema.safeParse(json("manifest.json"));
    if (!mres.success) fail(400, "bad_archive", "Hiroba の書き出しファイルではないか、新しすぎる形式です");
    const manifest = mres.data!;
    const chat = template ? [] : parse(chatSchema, json("chat.json") ?? []);
    const calendar = template ? [] : parse(calendarSchema, json("calendar.json") ?? []);

    // the document: rebuild it widget by widget from what passes the schema
    let source: Y.Doc;
    try {
      source = docFromState(entries["board.yjs"]!);
    } catch {
      return fail(400, "bad_archive", "board.yjs が壊れています");
    }
    const sw = getWidgetsMap(source);
    if (sw.size > LIMITS.maxWidgetsPerBoard) fail(400, "too_many_widgets", `ウィジェットは ${LIMITS.maxWidgetsPerBoard} 個までです`);

    // images first: they get new hashes here
    const remap = new Map<string, string>();
    let imagesSkipped = 0;
    for (const [name, data] of Object.entries(entries)) {
      const m = /^images\/([0-9a-f]{64})\./.exec(name);
      if (!m) continue;
      try {
        const r = await ingestImage(db, config, Buffer.from(data), user.id);
        remap.set(m[1]!, r.hash);
      } catch {
        imagesSkipped++;
      }
    }

    let membersSource: Y.Doc | null = null;
    if (entries["members.yjs"] && !template) {
      try {
        membersSource = docFromState(entries["members.yjs"]!);
      } catch {
        return fail(400, "bad_archive", "members.yjs が壊れています");
      }
    }
    const target = new Y.Doc();
    const tw = getWidgetsMap(target);
    const tm = getMetaMap(target);
    let skipped = 0;
    const hashes = new Set<string>();
    const kept = new Set<string>();
    target.transact(() => {
      sw.forEach((m, wid) => {
        if (!(m instanceof Y.Map)) return void skipped++;
        let w;
        try {
          w = widgetToJSON(wid, m);
        } catch {
          return void skipped++;
        }
        if (w.type === "image") {
          const old = ASSET_SRC.exec(String(w.props.src ?? ""))?.[1];
          const now = old && (remap.get(old) ?? old);
          if (now) {
            w = { ...w, props: { ...w.props, src: `/assets/${now}` } };
            hashes.add(now);
          }
        }
        if (checkWidgetSchema(w)) return void skipped++;
        let copy: Y.Map<unknown>;
        try {
          copy = cloneWidgetMap(m);
        } catch {
          return void skipped++;
        }
        if (w.type === "image") copy.set("props", w.props);
        // only values from the style table (D56) come in
        const style = cleanStyle(w.style);
        if (JSON.stringify(style) !== JSON.stringify(w.style)) copy.set("style", style);
        tw.set(wid, copy);
        kept.add(wid);
      });
      getMetaMap(source).forEach((v, k) => {
        if (!(v instanceof Y.AbstractType) && k.length <= 64) tm.set(k, structuredClone(v));
      });
    });
    // members-only replies: replies that pass the schema, nothing else
    const membersTarget = new Y.Doc();
    if (membersSource) {
      const mw = getWidgetsMap(membersTarget);
      membersTarget.transact(() =>
        getWidgetsMap(membersSource!).forEach((m, wid) => {
          if (!(m instanceof Y.Map) || m.get("type") !== "reply") return void skipped++;
          try {
            if (checkWidgetSchema(widgetToJSON(wid, m))) return void skipped++;
            mw.set(wid, cloneWidgetMap(m));
          } catch {
            skipped++;
          }
        }),
      );
    }
    // replies come in as imported (author: name only), with their images renamed (D74)
    const allWidgets = widgetsOf(target, membersTarget);
    const remapHash = (h: string) => {
      const now = remap.get(h) ?? h;
      hashes.add(now);
      return now;
    };
    const adopted = adoptReplies(target, remapHash);
    const adoptedMembers = adoptReplies(membersTarget, remapHash);
    for (const r of [...adopted, ...adoptedMembers]) allWidgets.set(r.id, r);
    const state = Y.encodeStateAsUpdate(target);

    // guest policy: known keys with the right types only (the board starts private anyway)
    const gp = manifest.guestPolicy ?? {};
    const guestPolicy: Partial<GuestPolicy> = {};
    for (const [k, v] of Object.entries(DEFAULT_GUEST_POLICY) as [keyof GuestPolicy, unknown][]) {
      if (typeof v === "boolean" && typeof gp[k] === "boolean") (guestPolicy as Record<string, unknown>)[k] = gp[k];
    }
    if (Array.isArray(gp.editableFrameIds)) guestPolicy.editableFrameIds = gp.editableFrameIds.filter((f): f is string => typeof f === "string" && kept.has(f)).slice(0, 100);

    const boardId = newId();
    const title = manifest.title.slice(0, 200);
    await db.tx(async (q) => {
      await q.query("INSERT INTO boards (id, owner_id, title, guest_policy) VALUES ($1, $2, $3, $4)", [boardId, user.id, title, Object.keys(guestPolicy).length ? guestPolicy : null]);
      if (template)
        await q.query(
          `UPDATE boards SET template_at = now(), template_description = $2, template_source_id = $3, template_version = $4, template_source_url = $5, template_source_sha256 = $6 WHERE id = $1`,
          [boardId, template.description || manifest.template?.description || "", template.id, template.version, template.url, template.sha256],
        );
      await q.query("INSERT INTO board_docs (board_id, state, updated_at) VALUES ($1, $2, now())", [boardId, Buffer.from(state)]);
      if (adoptedMembers.length) await q.query("INSERT INTO board_member_docs (board_id, state, updated_at) VALUES ($1, $2, now())", [boardId, Buffer.from(Y.encodeStateAsUpdate(membersTarget))]);
      await adoptRows(q, boardId, adopted, "board", allWidgets);
      await adoptRows(q, boardId, adoptedMembers, "members", allWidgets);
      const existing = hashes.size ? await q.query<{ hash: string }>("SELECT hash FROM assets WHERE hash = ANY($1)", [[...hashes]]) : [];
      for (const { hash } of existing) await q.query("INSERT INTO board_assets (board_id, hash) VALUES ($1, $2) ON CONFLICT DO NOTHING", [boardId, hash]);
      // chat and calendar rows only for widgets that made it in
      const msgs = chat.filter((c) => kept.has(c.room));
      for (let i = 0; i < msgs.length; i += 500) {
        const part = msgs.slice(i, i + 500);
        await q.query(
          `INSERT INTO chat_messages (id, board_id, room_id, author_name, body, created_at)
           SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])`,
          [part.map(() => newId()), part.map(() => boardId), part.map((c) => c.room), part.map((c) => c.author), part.map((c) => c.body), part.map((c) => c.at)],
        );
      }
      const evs = calendar.filter((e) => kept.has(e.calendar) && new Date(e.end) >= new Date(e.start));
      for (let i = 0; i < evs.length; i += 500) {
        const part = evs.slice(i, i + 500);
        await q.query(
          `INSERT INTO calendar_events (id, board_id, calendar_id, title, starts_at, ends_at, all_day, note, created_by, updated_by)
           SELECT *, $9, $9 FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[], $7::boolean[], $8::text[])`,
          [part.map(() => newId()), part.map(() => boardId), part.map((e) => e.calendar), part.map((e) => e.title), part.map((e) => e.start), part.map((e) => e.end), part.map((e) => e.allDay), part.map((e) => e.note), user.id],
        );
      }
    });
    const [b] = await db.query<BoardRow>("SELECT * FROM boards WHERE id = $1", [boardId]);
    return {
      board: { id: b!.id, title: b!.title },
      widgets: kept.size,
      skipped,
      images: remap.size,
      imagesSkipped,
      chat: chat.filter((c) => kept.has(c.room)).length,
      events: calendar.filter((e) => kept.has(e.calendar)).length,
      manifest,
    };
  }

  return { buildArchive, importArchive };
}
