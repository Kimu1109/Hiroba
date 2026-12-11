/**
 * External plugins (M5, design §8): widgets written by others, installed by an
 * instance admin as a zip of manifest.json + one self-contained index.html.
 *
 * A plugin page is served with `Content-Security-Policy: sandbox allow-scripts`
 * (an opaque origin even when opened on its own: no cookies, no access to
 * this site) and `connect-src 'none'` (no network at all), and the board shows
 * it in an iframe sandboxed the same way. Its only way out is postMessage to
 * the board, which lets it read and replace its own widget's data (JSON, size
 * limited, checked by the server like any other edit) — see web/plugin-host.
 */
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { z } from "zod";
import { PLUGIN_ID } from "@hiroba/shared";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { safeRequest } from "../net.ts";
import { fail, parse, requireUser } from "../http.ts";

const MAX_HTML = 512 * 1024;

const manifestSchema = z.object({
  id: z.string().regex(PLUGIN_ID, "id: 英小文字・数字・ハイフン"),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).default(""),
  version: z.string().trim().regex(/^\d+\.\d+\.\d+$/, "version: 1.0.0 の形"),
  width: z.number().int().min(40).max(4000).default(320),
  height: z.number().int().min(40).max(4000).default(240),
});

interface PluginRow {
  id: string;
  name: string;
  description: string;
  version: string;
  width: number;
  height: number;
  html: string;
  enabled: boolean;
  installed_at: Date;
  [k: string]: unknown;
}

const json = (p: PluginRow) => ({ id: p.id, name: p.name, description: p.description, version: p.version, width: p.width, height: p.height, enabled: p.enabled });

/** CSP for plugin pages: scripts and styles inline, images from data:/blob:, nothing else. */
export const PLUGIN_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/**
 * A catalog: a JSON file listing plugins to install, e.g.
 *   { "name": "…", "plugins": [{ "id", "name", "description", "version", "url": "…zip", "sha256": "…" }] }
 * The sha256 pins the exact zip: what gets installed is what the catalog's author listed.
 */
const catalogEntry = z.object({
  id: z.string().regex(PLUGIN_ID),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).default(""),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  url: z.string().min(1).max(1000),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});
const catalogSchema = z.object({ name: z.string().max(100).default(""), plugins: z.array(catalogEntry).max(200) });

/** a > b for x.y.z versions */
export const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x![i]! !== y![i]!) return x![i]! > y![i]!;
  return false;
};

export function pluginRoutes(app: FastifyInstance, db: Db, config: Config) {
  const admin = (req: Parameters<typeof requireUser>[0]) => {
    const u = requireUser(req);
    if (!u.isAdmin) fail(403, "forbidden", "プラグインを管理できるのは管理者です");
    return u;
  };

  // installed plugins: anyone (boards, public pages included, need them to draw plugin widgets)
  app.get("/api/plugins", async () => {
    const rows = await db.query<PluginRow>("SELECT * FROM plugins WHERE enabled ORDER BY name");
    return { plugins: rows.map(json) };
  });

  app.get("/plugins/:id/:version/index.html", async (req, reply) => {
    const p = z.object({ id: z.string().regex(PLUGIN_ID), version: z.string().max(20) }).safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const row = await db.one<PluginRow>("SELECT * FROM plugins WHERE id = $1 AND enabled", [p.data.id]);
    if (!row) return reply.code(404).send();
    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Content-Security-Policy", PLUGIN_CSP)
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      // the version is in the URL: a new version is a new URL
      .header("Cache-Control", row.version === p.data.version ? "public, max-age=86400" : "no-store")
      .send(row.html);
  });

  // ---- admin ----

  app.get("/api/admin/plugins", async (req) => {
    admin(req);
    const rows = await db.query<PluginRow>("SELECT * FROM plugins ORDER BY name");
    return { plugins: rows.map((r) => ({ ...json(r), installedAt: r.installed_at, size: Buffer.byteLength(r.html) })) };
  });

  /** Unpack and install (or upgrade, same id) a plugin zip: manifest.json + index.html. */
  async function installZip(buf: Uint8Array, userId: string, source: { url: string; sha256: string } | null, expectId?: string) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(buf, {
        filter: (f) => {
          if (f.name !== "manifest.json" && f.name !== "index.html") return false;
          if (f.originalSize > MAX_HTML) throw new Error("too large");
          return true;
        },
      });
    } catch {
      return fail(400, "bad_plugin", "manifest.json と index.html を含む zip を選んでください (index.html は 512KB まで)");
    }
    if (!entries["manifest.json"] || !entries["index.html"]) fail(400, "bad_plugin", "manifest.json と index.html の両方が必要です");
    let raw: unknown;
    try {
      raw = JSON.parse(strFromU8(entries["manifest.json"]!));
    } catch {
      return fail(400, "bad_plugin", "manifest.json が JSON ではありません");
    }
    const m = parse(manifestSchema, raw);
    if (expectId && m.id !== expectId) fail(400, "bad_plugin", `カタログのプラグイン (${expectId}) と zip の中身 (${m.id}) が違います`);
    const html = strFromU8(entries["index.html"]!);
    if (html.length > MAX_HTML) fail(400, "bad_plugin", "index.html が大きすぎます");
    const [row] = await db.query<PluginRow>(
      `INSERT INTO plugins (id, name, description, version, width, height, html, installed_by, source_url, source_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET name = $2, description = $3, version = $4, width = $5, height = $6, html = $7, installed_by = $8, installed_at = now(),
                                      source_url = $9, source_sha256 = $10
       RETURNING *`,
      [m.id, m.name, m.description, m.version, m.width, m.height, html, userId, source?.url ?? null, source?.sha256 ?? null],
    );
    return row!;
  }

  /** Install or upgrade from an uploaded zip. */
  app.post("/api/admin/plugins", async (req) => {
    const user = admin(req);
    const file = await req.file();
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large"));
    return { plugin: json(await installZip(new Uint8Array(buf), user.id, null)) };
  });

  // ---- distribution (M6): catalogs and URLs ----

  /** GET something on the internet with the SSRF rules (https only, outside tests). */
  async function fetchPublic(url: string, maxBytes: number, what: string): Promise<Buffer> {
    if (!/^https:\/\//i.test(url) && !config.allowPrivateFetch) fail(400, "https_only", `${what} は https の URL にしてください`);
    let r;
    try {
      r = await safeRequest(url, { maxBytes, timeoutMs: 15_000, allowPrivate: config.allowPrivateFetch === true });
    } catch (e) {
      return fail(502, "fetch_failed", `${what} を取得できません: ${(e as Error).message}`);
    }
    if (r.status !== 200) fail(502, "fetch_failed", `${what} を取得できません (HTTP ${r.status})`);
    if (r.truncated) fail(400, "too_large", `${what} が大きすぎます`);
    return r.body;
  }

  const catalogUrls = async (): Promise<string[]> => {
    const s = await db.one<{ value: string[] }>("SELECT value FROM instance_settings WHERE key = 'pluginCatalogs'");
    return s?.value ?? config.pluginCatalogs;
  };

  app.get("/api/admin/plugin-catalogs", async (req) => {
    admin(req);
    return { catalogs: await catalogUrls() };
  });

  app.put("/api/admin/plugin-catalogs", async (req) => {
    admin(req);
    const { catalogs } = parse(z.object({ catalogs: z.array(z.string().trim().url().max(500)).max(10) }), req.body);
    await db.query(
      `INSERT INTO instance_settings (key, value) VALUES ('pluginCatalogs', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(catalogs)],
    );
    return { catalogs };
  });

  /** Every catalog's plugins, with what is installed and whether an update is there. */
  app.get("/api/admin/plugin-catalog", async (req) => {
    admin(req);
    const installed = new Map((await db.query<PluginRow>("SELECT * FROM plugins")).map((p) => [p.id, p]));
    const entries: (z.infer<typeof catalogEntry> & { catalog: string; installed: string | null; update: boolean })[] = [];
    const errors: { catalog: string; message: string }[] = [];
    for (const url of await catalogUrls()) {
      try {
        const raw = JSON.parse((await fetchPublic(url, 256 * 1024, "カタログ")).toString("utf8"));
        const c = catalogSchema.parse(raw);
        for (const e of c.plugins) {
          const mine = installed.get(e.id);
          entries.push({ ...e, url: new URL(e.url, url).href, catalog: c.name || url, installed: mine?.version ?? null, update: !!mine && newer(e.version, mine.version) });
        }
      } catch (e) {
        errors.push({ catalog: url, message: (e as { message?: string }).message?.slice(0, 200) ?? "読めません" });
      }
    }
    return { entries, errors };
  });

  /** Install from a URL. From a catalog the sha256 is required, and must match. */
  app.post("/api/admin/plugins/install-url", async (req) => {
    const user = admin(req);
    const b = parse(z.object({ url: z.string().trim().url().max(1000), sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(), id: z.string().regex(PLUGIN_ID).optional() }), req.body);
    const buf = await fetchPublic(b.url, 1024 * 1024, "プラグイン");
    const hash = createHash("sha256").update(buf).digest("hex");
    if (b.sha256 && hash !== b.sha256.toLowerCase()) fail(400, "hash_mismatch", "ダウンロードしたプラグインがカタログの記載 (SHA-256) と一致しません。導入をやめました");
    return { plugin: json(await installZip(new Uint8Array(buf), user.id, { url: b.url, sha256: hash }, b.id)) };
  });

  /** The installed plugin as a zip, to share it or put it in a catalog. */
  app.get("/api/admin/plugins/:id/download", async (req, reply) => {
    admin(req);
    const { id } = parse(z.object({ id: z.string().regex(PLUGIN_ID) }), req.params);
    const p = await db.one<PluginRow>("SELECT * FROM plugins WHERE id = $1", [id]);
    if (!p) fail(404, "not_found");
    const manifest = { id: p!.id, name: p!.name, description: p!.description, version: p!.version, width: p!.width, height: p!.height };
    const zip = zipSync({ "manifest.json": strToU8(JSON.stringify(manifest, null, 2)), "index.html": strToU8(p!.html) });
    const sha256 = createHash("sha256").update(zip).digest("hex");
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="${p!.id}-${p!.version}.zip"`)
      .header("X-Plugin-SHA256", sha256)
      .send(Buffer.from(zip));
  });

  app.patch("/api/admin/plugins/:id", async (req) => {
    admin(req);
    const { id } = parse(z.object({ id: z.string().regex(PLUGIN_ID) }), req.params);
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    const r = await db.query("UPDATE plugins SET enabled = $2 WHERE id = $1 RETURNING id", [id, enabled]);
    if (!r.length) fail(404, "not_found");
    return { ok: true };
  });

  app.delete("/api/admin/plugins/:id", async (req) => {
    admin(req);
    const { id } = parse(z.object({ id: z.string().regex(PLUGIN_ID) }), req.params);
    await db.query("DELETE FROM plugins WHERE id = $1", [id]);
    return { ok: true };
  });
}
