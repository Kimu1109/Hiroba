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
import { strFromU8, unzipSync } from "fflate";
import { z } from "zod";
import { PLUGIN_ID } from "@hiroba/shared";
import type { Db } from "../db.ts";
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

export function pluginRoutes(app: FastifyInstance, db: Db) {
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

  /** Install or upgrade (same id) from a zip: manifest.json + index.html. */
  app.post("/api/admin/plugins", async (req) => {
    const user = admin(req);
    const file = await req.file();
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large"));
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(buf), {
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
    const html = strFromU8(entries["index.html"]!);
    if (html.length > MAX_HTML) fail(400, "bad_plugin", "index.html が大きすぎます");
    const [row] = await db.query<PluginRow>(
      `INSERT INTO plugins (id, name, description, version, width, height, html, installed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET name = $2, description = $3, version = $4, width = $5, height = $6, html = $7, installed_by = $8, installed_at = now()
       RETURNING *`,
      [m.id, m.name, m.description, m.version, m.width, m.height, html, user.id],
    );
    return { plugin: json(row!) };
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
