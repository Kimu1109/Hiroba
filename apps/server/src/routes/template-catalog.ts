/**
 * Template distribution (M7, D54): a template travels as a template file — a
 * board archive (D30) with only the layout and its images, and `template`
 * (id, description, version) in its manifest. Admins install template files
 * from catalogs (like plugin catalogs, M6), from a URL or as an upload; an
 * installed template is a board of the admin's offered as a template, so it
 * appears in everyone's "new board" list.
 *
 *   GET  /api/boards/:id/template-file          a shared template (or your own board) as a template file
 *   GET  /api/admin/template-catalogs           PUT to change: the catalog URLs
 *   GET  /api/admin/template-catalog            every catalog's templates, installed or with an update
 *   POST /api/admin/templates/install-url       { url, sha256?, id? }
 *   POST /api/admin/templates/install           a template file upload
 *
 * Catalog: { "name": "…", "templates": [{ "id", "name", "description", "version", "url", "sha256" }] }
 */
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { boardAccess, type BoardRow } from "../access.ts";
import { catalogUrls, fetchPublic, newer } from "../distribution.ts";
import { fail, parse, requireUser } from "../http.ts";
import type { TemplateSource, transferRoutes } from "./transfer.ts";

const TEMPLATE_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const catalogEntry = z.object({
  id: z.string().regex(TEMPLATE_ID),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).default(""),
  version: z.string().regex(VERSION),
  url: z.string().min(1).max(1000),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});
const catalogSchema = z.object({ name: z.string().max(100).default(""), templates: z.array(catalogEntry).max(200) });

type Archives = ReturnType<typeof transferRoutes>;

export function templateCatalogRoutes(app: FastifyInstance, db: Db, config: Config, archives: Archives) {
  const admin = (req: Parameters<typeof requireUser>[0]) => {
    const u = requireUser(req);
    if (!u.isAdmin) fail(403, "forbidden", "管理者だけが使えます");
    return u;
  };
  const maxBytes = () => config.maxImportMb * 1024 * 1024;
  const catalogs = () => catalogUrls(db, "templateCatalogs", config.templateCatalogs);

  /** Install a template file; a newer version of the same template replaces the old one. */
  async function install(buf: Uint8Array, userId: string, source: Omit<TemplateSource, "description" | "id" | "version"> & { id?: string; version?: string; description?: string }) {
    const r = await archives.importArchive(buf, userId, {
      id: source.id ?? null,
      version: source.version ?? null,
      url: source.url,
      sha256: source.sha256,
      description: source.description ?? "",
    });
    const t = r.manifest.template;
    if (!t) {
      await db.query("UPDATE boards SET deleted_at = now() WHERE id = $1", [r.board.id]);
      fail(400, "not_template", "テンプレートのファイルではありません (ボードの書き出しファイルは「読み込む」から開けます)");
    }
    const id = source.id ?? t!.id ?? null;
    if (source.id && t!.id && source.id !== t!.id) {
      await db.query("UPDATE boards SET deleted_at = now() WHERE id = $1", [r.board.id]);
      fail(400, "id_mismatch", `カタログのテンプレート (${source.id}) とファイルの中身 (${t!.id}) が違います`);
    }
    await db.query("UPDATE boards SET template_source_id = $2, template_version = $3 WHERE id = $1", [r.board.id, id, source.version ?? t!.version ?? null]);
    // the template it replaces (same id) stops being offered; boards made from it are unaffected
    if (id) await db.query("UPDATE boards SET deleted_at = now() WHERE template_source_id = $1 AND id <> $2 AND deleted_at IS NULL", [id, r.board.id]);
    return { id: r.board.id, title: r.board.title, templateId: id, version: source.version ?? t!.version ?? null, widgets: r.widgets, images: r.images };
  }

  app.get("/api/boards/:id/template-file", async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const a = await boardAccess(db, id, user.id);
    const row = a?.board ?? (await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL", [id]));
    // your own board, or a board its owner offers as a template (anyone may already copy it)
    const mine = a?.role === "owner" || user.isAdmin;
    if (!row || (!mine && !row.template_at)) fail(404, "not_found");
    const b = row!;
    const templateId =
      (b.template_source_id as string | null) ??
      (b.title
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || `template-${b.id.slice(0, 8).toLowerCase()}`);
    const zip = await archives.buildArchive(b, {
      chat: false,
      template: {
        id: TEMPLATE_ID.test(templateId) ? templateId : `template-${b.id.slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "0")}`,
        description: String(b.template_description ?? ""),
        version: (b.template_version as string | null) ?? "1.0.0",
      },
    });
    const sha256 = createHash("sha256").update(zip).digest("hex");
    const name = `${b.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 80) || "template"}.template.zip`;
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="template.zip"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .header("X-Template-SHA256", sha256)
      .send(Buffer.from(zip));
  });

  app.get("/api/admin/template-catalogs", async (req) => {
    admin(req);
    return { catalogs: await catalogs() };
  });

  app.put("/api/admin/template-catalogs", async (req) => {
    admin(req);
    const { catalogs: list } = parse(z.object({ catalogs: z.array(z.string().trim().url().max(500)).max(10) }), req.body);
    await db.query(
      `INSERT INTO instance_settings (key, value) VALUES ('templateCatalogs', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(list)],
    );
    return { catalogs: list };
  });

  app.get("/api/admin/template-catalog", async (req) => {
    admin(req);
    const rows = await db.query<{ template_source_id: string; template_version: string | null }>(
      "SELECT template_source_id, template_version FROM boards WHERE template_source_id IS NOT NULL AND template_at IS NOT NULL AND deleted_at IS NULL",
    );
    const installed = new Map(rows.map((r) => [r.template_source_id, r.template_version ?? "0.0.0"]));
    const entries: (z.infer<typeof catalogEntry> & { catalog: string; installed: string | null; update: boolean })[] = [];
    const errors: { catalog: string; message: string }[] = [];
    for (const url of await catalogs()) {
      try {
        const c = catalogSchema.parse(JSON.parse((await fetchPublic(config, url, 256 * 1024, "カタログ")).toString("utf8")));
        for (const e of c.templates) {
          const mine = installed.get(e.id) ?? null;
          entries.push({ ...e, url: new URL(e.url, url).href, catalog: c.name || url, installed: mine, update: !!mine && newer(e.version, mine) });
        }
      } catch (e) {
        errors.push({ catalog: url, message: (e as { message?: string }).message?.slice(0, 200) ?? "読めません" });
      }
    }
    return { entries, errors };
  });

  /** From a catalog: the sha256 is required and must match, and the file must be the template the catalog names. */
  app.post("/api/admin/templates/install-url", async (req) => {
    const user = admin(req);
    const b = parse(
      z.object({
        url: z.string().trim().url().max(1000),
        sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
        id: z.string().regex(TEMPLATE_ID).optional(),
        version: z.string().regex(VERSION).optional(),
        description: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    const buf = await fetchPublic(config, b.url, maxBytes(), "テンプレート");
    const hash = createHash("sha256").update(buf).digest("hex");
    if (b.sha256 && hash !== b.sha256.toLowerCase()) fail(400, "hash_mismatch", "ダウンロードしたテンプレートがカタログの記載 (SHA-256) と一致しません。追加をやめました");
    return { template: await install(new Uint8Array(buf), user.id, { url: b.url, sha256: hash, id: b.id, version: b.version, description: b.description }) };
  });

  app.post("/api/admin/templates/install", async (req) => {
    const user = admin(req);
    const file = await req.file({ limits: { fileSize: maxBytes() } });
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", `追加できるファイルは ${config.maxImportMb}MB までです`));
    const hash = createHash("sha256").update(buf).digest("hex");
    return { template: await install(new Uint8Array(buf), user.id, { url: null, sha256: hash }) };
  });
}
