/**
 * Link previews for embed widgets, fetched by the server (D29).
 *
 * Fetching a URL someone typed is a classic SSRF hole: see net.ts for the
 * checks on every hop. HTML and images only, small size caps.
 * The page's title / description / image are kept in link_previews; the image
 * is re-encoded with sharp and served from /og/<id>.webp, so viewers never
 * load anything from the linked site (which would leak their IPs to it).
 */
import { FetchError, safeRequest } from "./net.ts";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Db } from "./db.ts";

export interface FetchOptions {
  maxBytes: number;
  accept: string;
  /** Tests only: allow loopback/private addresses and any port. */
  allowPrivate?: boolean;
  timeoutMs?: number;
}

/** GET a public http(s) URL (2xx only). */
export async function safeFetch(raw: string, o: FetchOptions) {
  const r = await safeRequest(raw, {
    headers: { Accept: o.accept, "Accept-Language": "ja,en;q=0.8" },
    maxBytes: o.maxBytes,
    allowPrivate: o.allowPrivate,
    timeoutMs: o.timeoutMs ?? 6000,
  });
  if (r.status < 200 || r.status >= 300) throw new FetchError(`status ${r.status}`);
  return r;
}

// ---- HTML → preview ----

export interface Preview {
  title: string;
  description: string;
  siteName: string;
  imageUrl: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const clean = (s: string | undefined, max: number) => decodeEntities(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function charsetOf(contentType: string, head: string): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader;
  return /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
}

export { isPublicAddress } from "./net.ts";

export function parsePreview(body: Buffer, contentType: string, pageUrl: string): Preview {
  const ascii = body.subarray(0, 4096).toString("latin1");
  let html: string;
  try {
    html = new TextDecoder(charsetOf(contentType, ascii)).decode(body);
  } catch {
    html = new TextDecoder().decode(body);
  }
  const head = html.slice(0, (html.search(/<\/head>/i) + 1 || 200_000) + 7);
  const meta = new Map<string, string>();
  for (const tag of head.match(/<meta\s[^>]*>/gi) ?? []) {
    const attrs: Record<string, string> = {};
    for (const a of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g)) attrs[a[1]!.toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (key && attrs.content !== undefined && !meta.has(key)) meta.set(key, attrs.content);
  }
  const title = meta.get("og:title") ?? meta.get("twitter:title") ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  const description = meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description");
  let imageUrl = "";
  const img = clean(meta.get("og:image:secure_url") ?? meta.get("og:image") ?? meta.get("og:image:url") ?? meta.get("twitter:image"), 2048);
  if (img) {
    try {
      const u = new URL(img, pageUrl);
      if (u.protocol === "https:" || u.protocol === "http:") imageUrl = u.toString();
    } catch {
      /* ignore */
    }
  }
  return {
    title: clean(title, 300),
    description: clean(description, 500),
    siteName: clean(meta.get("og:site_name"), 100) || new URL(pageUrl).hostname,
    imageUrl,
  };
}

// ---- cache ----

export interface PreviewJson {
  url: string;
  ok: boolean;
  title: string;
  description: string;
  siteName: string;
  /** same-origin thumbnail, or null */
  image: string | null;
}

const OK_TTL = 7 * 86400_000;
const FAIL_TTL = 3600_000;

export const previewId = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 32);

/** Strip the fragment and normalise; null when not an http(s) URL. */
export function normaliseUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

export class LinkPreviews {
  private inflight = new Map<string, Promise<PreviewJson>>();
  readonly dir: string;

  constructor(
    private readonly db: Db,
    dataDir: string,
    private readonly allowPrivate = false,
  ) {
    this.dir = join(dataDir, "previews");
  }

  /** Cached preview, if fresh enough. */
  async cached(url: string): Promise<PreviewJson | null> {
    const [r] = await this.db.query<{ ok: boolean; title: string; description: string; site_name: string; has_image: boolean; fetched_at: Date }>(
      "SELECT ok, title, description, site_name, has_image, fetched_at FROM link_previews WHERE id = $1",
      [previewId(url)],
    );
    if (!r || Date.now() - r.fetched_at.getTime() > (r.ok ? OK_TTL : FAIL_TTL)) return null;
    return { url, ok: r.ok, title: r.title, description: r.description, siteName: r.site_name, image: r.has_image ? `/og/${previewId(url)}.webp` : null };
  }

  /** Fetch (once at a time per URL) and store. */
  fetch(url: string): Promise<PreviewJson> {
    let p = this.inflight.get(url);
    if (!p) {
      p = this.load(url).finally(() => this.inflight.delete(url));
      this.inflight.set(url, p);
    }
    return p;
  }

  get busy() {
    return this.inflight.size;
  }

  private async load(url: string): Promise<PreviewJson> {
    const id = previewId(url);
    let pv: Preview | null = null;
    let hasImage = false;
    try {
      const page = await safeFetch(url, { maxBytes: 512 * 1024, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowPrivate: this.allowPrivate });
      if (/^(text\/html|application\/xhtml\+xml)/i.test(page.contentType)) pv = parsePreview(page.body, page.contentType, page.url);
      else if (/^image\//i.test(page.contentType)) pv = { title: "", description: "", siteName: new URL(page.url).hostname, imageUrl: page.url };
      else pv = { title: "", description: "", siteName: new URL(page.url).hostname, imageUrl: "" };
      if (pv.imageUrl) hasImage = await this.thumbnail(id, pv.imageUrl);
    } catch {
      pv = null;
    }
    const row = {
      ok: !!pv,
      title: pv?.title ?? "",
      description: pv?.description ?? "",
      siteName: pv?.siteName ?? (new URL(url).hostname || ""),
    };
    await this.db.query(
      `INSERT INTO link_previews (id, url, ok, title, description, site_name, has_image, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (id) DO UPDATE SET ok = $3, title = $4, description = $5, site_name = $6, has_image = $7, fetched_at = now()`,
      [id, url, row.ok, row.title, row.description, row.siteName, hasImage],
    );
    return { url, ...row, image: hasImage ? `/og/${id}.webp` : null };
  }

  private async thumbnail(id: string, imageUrl: string): Promise<boolean> {
    try {
      const img = await safeFetch(imageUrl, { maxBytes: 5 * 1024 * 1024, accept: "image/*", allowPrivate: this.allowPrivate });
      if (img.truncated || !/^image\/(png|jpeg|gif|webp|avif)/i.test(img.contentType)) return false;
      const out = await sharp(img.body, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer();
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, `${id}.webp`), out);
      return true;
    } catch {
      return false;
    }
  }
}
