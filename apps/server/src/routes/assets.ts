/**
 * Image upload and delivery.
 *
 * Upload: the original bytes are hashed (SHA-256, content addressing: the
 * same image is stored once), decoded by sharp, auto-rotated, re-encoded
 * without metadata (EXIF/GPS stripped) and saved in three sizes.
 * SVG and anything sharp cannot decode is rejected.
 *
 * Delivery: /assets/<hash>/<256|1024|orig>, immutable, long cache.
 * Asset URLs are unguessable but not access-controlled (like most CDNs);
 * see docs/DESIGN.md §10.
 */
import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { atLeast, boardAccess, policyOf } from "../access.ts";
import { fail, parse } from "../http.ts";
import { sha256 } from "../ids.ts";

const ALLOWED = new Set(["jpeg", "png", "webp", "gif", "avif"]);
const SIZES = { 256: 256, 1024: 1024 } as const;
const MAX_PIXELS = 50_000_000; // decompression-bomb guard
sharp.concurrency(1); // small VPS: one libvips thread per job
let queue: Promise<unknown> = Promise.resolve(); // and one job at a time

export const assetDir = (config: Config, hash: string) => join(config.dataDir, "assets", hash.slice(0, 2), hash);

/** Store an image (if new) and return its content hash and size. Throws 415 for anything that is not a supported image. */
export async function ingestImage(db: Db, config: Config, buf: Buffer, userId: string | null) {
  const hash = sha256(buf);
  const existing = await db.one<{ width: number; height: number }>("SELECT width, height FROM assets WHERE hash = $1", [hash]);
  if (existing) return { hash, ...existing };
  const job = queue.then(() => processImage(buf, assetDir(config, hash)));
  queue = job.catch(() => {});
  const r = await job;
  await db.query(
    `INSERT INTO assets (hash, mime, size, width, height, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (hash) DO NOTHING`,
    [hash, r.mime, buf.length, r.width, r.height, userId],
  );
  return { hash, width: r.width, height: r.height };
}

export function assetRoutes(app: FastifyInstance, db: Db, config: Config) {
  const dirOf = (hash: string) => assetDir(config, hash);

  app.post("/api/assets", async (req) => {
    if (!req.user && !req.guest) fail(401, "login_required");
    const user = req.user;
    const { board } = parse(z.object({ board: z.string().min(1).max(64) }), req.query);
    const a = await boardAccess(db, board, user?.id ?? null);
    const gp = a && policyOf(a.board).guestPolicy;
    const guestMay = a?.role === "guest" && gp!.canEdit && gp!.canUploadImage;
    if (!a || !(atLeast(a.role, "editor") || guestMay)) fail(403, "forbidden", "このボードに画像を追加する権限がありません");

    const file = await req.file();
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", `画像は ${config.maxUploadMb}MB までです`));

    const { hash, width, height } = await ingestImage(db, config, buf, user?.id ?? null);
    await db.query("INSERT INTO board_assets (board_id, hash) VALUES ($1, $2) ON CONFLICT DO NOTHING", [board, hash]);
    return { asset: { hash, width, height, src: `/assets/${hash}` } };
  });

  const params = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), size: z.enum(["256", "1024", "orig"]) });
  app.get("/assets/:hash/:size", async (req, reply) => {
    const p = params.safeParse(req.params);
    if (!p.success) return reply.code(404).send();
    const row = await db.one<{ mime: string }>("SELECT mime FROM assets WHERE hash = $1", [p.data.hash]);
    if (!row) return reply.code(404).send();
    const isOrig = p.data.size === "orig";
    const path = join(dirOf(p.data.hash), isOrig ? "orig" : `${p.data.size}.webp`);
    const st = await stat(path).catch(() => null);
    if (!st) return reply.code(404).send();
    return reply
      .header("Content-Type", isOrig ? row.mime : "image/webp")
      .header("Content-Length", st.size)
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("Cross-Origin-Resource-Policy", "cross-origin")
      .send(createReadStream(path));
  });
}

async function processImage(buf: Buffer, dir: string) {
  let meta: Metadata;
  try {
    meta = await sharp(buf, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    return fail(415, "unsupported_image", "対応していない画像形式です (PNG / JPEG / WebP / GIF / AVIF)");
  }
  if (!meta.format || !ALLOWED.has(meta.format)) fail(415, "unsupported_image", "対応していない画像形式です (PNG / JPEG / WebP / GIF / AVIF)");
  const animated = (meta.pages ?? 1) > 1;
  const input = () => sharp(buf, { limitInputPixels: MAX_PIXELS, animated }).rotate(); // apply EXIF orientation

  // original: same format, re-encoded so no metadata survives
  const fmt = meta.format as "jpeg" | "png" | "webp" | "gif" | "avif";
  const orig = await input().toFormat(fmt, fmt === "jpeg" ? { quality: 90, mozjpeg: true } : {}).toBuffer({ resolveWithObject: true });

  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  await mkdir(tmp, { recursive: true });
  await writeFile(join(tmp, "orig"), orig.data);
  for (const [name, px] of Object.entries(SIZES)) {
    const out = await input().resize({ width: px, height: px, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    await writeFile(join(tmp, `${name}.webp`), out);
  }
  await mkdir(join(dir, ".."), { recursive: true });
  await rename(tmp, dir).catch(async (e) => {
    // a concurrent upload of the same image won the race: fine
    if ((e as NodeJS.ErrnoException).code !== "ENOTEMPTY" && (e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  });
  const height = animated && meta.pageHeight ? meta.pageHeight : orig.info.height;
  return { mime: `image/${fmt}`, width: orig.info.width, height };
}
