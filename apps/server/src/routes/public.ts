/**
 * Public pages (D2, D13).
 *   /s/<slug>   a board whose visibility is "public-view"
 *   /           the instance's top board, when the admin has chosen one
 *
 * The page is the normal web app (it opens the board live, read-only), but the
 * server fills in <title>, a description, link-preview (OGP) tags and the
 * board's text in <noscript>, so search engines and chat apps see the content.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { boardOutline, docFromState, getMetaMap } from "@hiroba/shared";
import type { Config } from "../config.ts";
import { appHtml } from "../base.ts";
import { brandingOf } from "./branding.ts";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { boardAccess, type BoardRow } from "../access.ts";
import { fail, parse } from "../http.ts";
import { boardJson, SLUG_RE } from "./boards.ts";
import type { Secrets } from "../secrets.ts";

export const TOP_BOARD = "topBoardId";

export function publicRoutes(app: FastifyInstance, db: Db, sync: Sync, config: Config, secrets: Secrets) {
  const bySlug = (slug: string) => db.one<BoardRow>("SELECT * FROM boards WHERE slug = $1 AND deleted_at IS NULL", [slug]);
  const isPublic = (b: BoardRow) => b.visibility === "public-view" || b.visibility === "public-edit";

  /** The top board, if one is set and still public. */
  async function topBoard(): Promise<BoardRow | undefined> {
    const s = await db.one<{ value: string }>("SELECT value FROM instance_settings WHERE key = $1", [TOP_BOARD]);
    if (!s?.value) return undefined;
    const b = await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL", [s.value]);
    return b && isPublic(b) && b.slug ? b : undefined;
  }

  app.get("/api/public/:slug", async (req) => {
    const { slug } = parse(z.object({ slug: z.string().regex(SLUG_RE) }), req.params);
    const b = await bySlug(slug);
    // members may preview a board's page before it is public
    const a = b && (await boardAccess(db, b.id, req.user?.id ?? null));
    if (!b || !a || (!isPublic(b) && !req.user)) fail(404, "not_found", "ページが見つかりません");
    if (a!.role !== "owner" && (await sync.isBanned(b!.id, { userId: req.user?.id ?? null, guestId: req.guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })))
      fail(403, "banned", "このページには参加できません");
    return { board: boardJson(b!, a!.role, a!.member) };
  });

  // ---- server-rendered HTML ----

  async function template(): Promise<string | null> {
    if (!config.webDist) return null;
    const html = await readFile(join(config.webDist, "index.html"), "utf8").catch(() => null); // small; re-read so rebuilds show up
    return html && appHtml(html, config.basePath, config.fonts, await brandingOf(db));
  }

  async function sendPage(reply: FastifyReply, b: BoardRow, path: string) {
    const html = await template();
    if (!html) return reply.code(404).send({ error: "not_found" });
    // draft mode: the page shows (and search engines read) the published version only
    const state = b.publish_mode === "draft" ? ((b.published_state as Buffer | null) ?? new Uint8Array()) : await sync.currentState(b.id);
    const doc = docFromState(state);
    const outline = boardOutline(doc);
    const brand = await brandingOf(db);
    // the owner may pick the preview image (M8); else the board's first image
    const chosen = getMetaMap(doc).get("ogImage");
    const ogImage = typeof chosen === "string" && /^\/assets\/[0-9a-f]{64}$/.test(chosen) ? chosen : outline.image;
    const text = outline.sections.flatMap((s) => [s.title, ...s.texts]).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const description = text.length > 160 ? `${text.slice(0, 157)}…` : text;
    const url = `${config.publicUrl}${path}`;
    const image = ogImage ? `${config.assetsUrl || config.publicUrl}${ogImage}/1024` : "";
    const head = [
      `<title>${esc(b.title)}</title>`,
      `<meta name="description" content="${esc(description)}">`,
      `<link rel="canonical" href="${esc(url)}">`,
      `<meta property="og:type" content="website">`,
      brand.siteName ? `<meta property="og:site_name" content="${esc(brand.siteName)}">` : "",
      `<meta property="og:title" content="${esc(b.title)}">`,
      `<meta property="og:description" content="${esc(description)}">`,
      `<meta property="og:url" content="${esc(url)}">`,
      image ? `<meta property="og:image" content="${esc(image)}">` : "",
      `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    ].join("\n    ");
    const body = [
      `<noscript>`,
      brand.header.text || brand.header.links.length ? `<header>${esc(brand.header.text)} ${brand.header.links.map((l) => `<a href="${esc(l.url.startsWith("/") ? config.basePath + l.url : l.url)}">${esc(l.label)}</a>`).join(" ")}</header>` : "",
      `<article class="seo">`,
      `<h1>${esc(b.title)}</h1>`,
      ...outline.sections.map(
        (s) => `<section>${s.title ? `<h2>${esc(s.title)}</h2>` : ""}${s.texts.map((t) => `<p>${esc(t).replace(/\n/g, "<br>")}</p>`).join("")}</section>`,
      ),
      `</article>`,
      brand.footer.text || brand.footer.links.length ? `<footer>${esc(brand.footer.text)} ${brand.footer.links.map((l) => `<a href="${esc(l.url.startsWith("/") ? config.basePath + l.url : l.url)}">${esc(l.label)}</a>`).join(" ")}</footer>` : "",
      `</noscript>`,
    ].join("\n");
    const page = html.replace(/<title>[^<]*<\/title>/, head).replace('<div id="root"></div>', `<div id="root"></div>\n${body}`);
    return reply.header("Content-Type", "text/html; charset=utf-8").header("Cache-Control", "no-cache").send(page);
  }

  app.get("/s/:slug", async (req, reply) => {
    const p = z.object({ slug: z.string().regex(SLUG_RE) }).safeParse(req.params);
    const b = p.success ? await bySlug(p.data.slug) : undefined;
    if (!b || !isPublic(b)) {
      // not public (yet): the app shows "not found" or a member preview; keep it out of search engines
      const html = await template();
      return html ? reply.header("Content-Type", "text/html; charset=utf-8").header("X-Robots-Tag", "noindex").send(html) : reply.code(404).send();
    }
    return sendPage(reply, b, `/s/${b.slug}`);
  });

  return {
    topBoard,
    /** "/" with a top board: its public page. Returns false when there is none. */
    async sendTop(reply: FastifyReply) {
      const b = await topBoard();
      if (!b) return false;
      await sendPage(reply, b, "/");
      return true;
    },
  };
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
