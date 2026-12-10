/** Embed widget: server-side link previews (D29). See linkpreview.ts for the SSRF rules. */
import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";
import { LinkPreviews, normaliseUrl } from "../linkpreview.ts";

const MAX_PARALLEL = 4;

export function embedRoutes(app: FastifyInstance, db: Db, config: Config) {
  const previews = new LinkPreviews(db, config.dataDir, config.previewAllowPrivate === true);
  // uncached fetches only: anyone can ask (public pages show cards too)
  const fetching = new RateLimiter(30, 10 * 60_000);

  app.get("/api/og", async (req) => {
    const q = parse(z.object({ url: z.string().min(1).max(2048) }), req.query);
    const url = normaliseUrl(q.url);
    if (!url) return fail(400, "bad_url", "http(s) の URL を指定してください");
    const hit = await previews.cached(url);
    if (hit) return hit;
    if (!fetching.take(req.ip)) fail(429, "too_many_requests", "しばらく待ってから試してください");
    if (previews.busy >= MAX_PARALLEL) fail(503, "busy", "混み合っています。少し待ってから試してください");
    return previews.fetch(url);
  });

  app.get("/og/:file", async (req, reply) => {
    const m = /^([0-9a-f]{32})\.webp$/.exec((req.params as { file: string }).file);
    if (!m) return reply.code(404).send();
    const path = join(previews.dir, `${m[1]}.webp`);
    const st = await stat(path).catch(() => null);
    if (!st) return reply.code(404).send();
    return reply
      .header("Content-Type", "image/webp")
      .header("Content-Length", st.size)
      .header("Cache-Control", "public, max-age=86400")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .send(createReadStream(path));
  });
}
