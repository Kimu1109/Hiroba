/**
 * Site branding (M8, D62): the site's name, logo, accent colour, favicon, and
 * a header / footer for public pages. Fixed fields only — no CSS or HTML.
 *   GET  /api/branding               anyone (the login page and public pages use it)
 *   PUT  /api/admin/branding         admins: change some fields
 *   POST /api/admin/branding/image   admins: upload the logo or favicon (the normal image pipeline)
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HUE_IDS } from "@hiroba/shared";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { fail, parse, requireUser } from "../http.ts";
import { ingestImage } from "./assets.ts";

const asset = z.string().regex(/^\/assets\/[0-9a-f]{64}$/);
const link = z.object({
  label: z.string().trim().min(1).max(40),
  // a page of this site ("/s/about") or another site (http/https)
  url: z.string().trim().max(500).refine((u) => /^https?:\/\//i.test(u) || /^\/(?!\/)/.test(u), "https:// か / で始まる URL"),
});
const bar = z.object({ text: z.string().trim().max(200).default(""), links: z.array(link).max(5).default([]) });
export const brandingSchema = z.object({
  siteName: z.string().trim().max(40).default(""),
  logo: asset.nullable().default(null),
  favicon: asset.nullable().default(null),
  accent: z.enum(HUE_IDS).nullable().default(null),
  header: bar.default({ text: "", links: [] }),
  footer: bar.default({ text: "", links: [] }),
});
export type Branding = z.infer<typeof brandingSchema>;
const KEY = "branding";

let cache: Branding | null = null;

/** The site's branding (defaults when the admin set none). */
export async function brandingOf(db: Db): Promise<Branding> {
  if (cache) return cache;
  const row = await db.one<{ value: unknown }>("SELECT value FROM instance_settings WHERE key = $1", [KEY]);
  const r = brandingSchema.safeParse(row?.value ?? {});
  cache = r.success ? r.data : brandingSchema.parse({});
  return cache;
}

export function brandingRoutes(app: FastifyInstance, db: Db, config: Config) {
  const admin = (req: Parameters<typeof requireUser>[0]) => {
    const u = requireUser(req);
    if (!u.isAdmin) fail(403, "forbidden", "管理者だけが使えます");
    return u;
  };

  app.get("/api/branding", async () => ({ branding: await brandingOf(db) }));

  app.put("/api/admin/branding", async (req) => {
    admin(req);
    // only the fields sent change (a schema without defaults: defaults would reset the others)
    const patch = parse(
      z.object({ siteName: z.string().trim().max(40), logo: asset.nullable(), favicon: asset.nullable(), accent: z.enum(HUE_IDS).nullable(), header: bar, footer: bar }).partial(),
      req.body,
    );
    const next = brandingSchema.parse({ ...(await brandingOf(db)), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    await db.query(
      `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [KEY, JSON.stringify(next)],
    );
    cache = next;
    return { branding: next };
  });

  app.post("/api/admin/branding/image", async (req) => {
    const user = admin(req);
    const file = await req.file({ limits: { fileSize: Math.min(config.maxUploadMb, 5) * 1024 * 1024 } });
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", "画像が大きすぎます"));
    try {
      // re-encoded and stripped of metadata like any upload
      const r = await ingestImage(db, config, buf, user.id);
      return { src: `/assets/${r.hash}` };
    } catch {
      return fail(400, "bad_image", "画像として読めません");
    }
  });
}
