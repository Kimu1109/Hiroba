/**
 * Link previews for embed widgets, fetched by the server (D29).
 *
 * Fetching a URL someone typed is a classic SSRF hole, so every hop is checked:
 *  - only http(s) on ports 80/443;
 *  - every address the name resolves to must be public (no loopback, private,
 *    link-local, CGNAT, multicast, documentation, IPv4-mapped/NAT64 forms...),
 *    and the connection is made to the address that was checked (no DNS
 *    rebinding between check and connect);
 *  - redirects are followed by hand (max 4), each one checked again;
 *  - small timeouts and size caps; HTML and images only.
 * The page's title / description / image are kept in link_previews; the image
 * is re-encoded with sharp and served from /og/<id>.webp, so viewers never
 * load anything from the linked site (which would leak their IPs to it).
 */
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Db } from "./db.ts";

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32],
  ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");
// (no ::ffff:0:0/96 rule: BlockList would match every IPv4 address against it; mapped forms are refused in isPublicAddress)

/** IPv4 inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d or ::ffff:hhhh:hhhh), if it is one. */
function mappedV4(a: string): string | null {
  const m = /^::ffff:(?:0:)?(.+)$/i.exec(a);
  if (!m) return null;
  if (isIP(m[1]!) === 4) return m[1]!;
  const h = /^([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(m[1]!);
  if (!h) return null;
  const n = (parseInt(h[1]!, 16) << 16) | parseInt(h[2]!, 16);
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function isPublicAddress(addr: string): boolean {
  const a = addr.replace(/^\[|\]$/g, "").split("%")[0]!;
  const fam = isIP(a);
  if (fam === 4) return !blocked.check(a, "ipv4");
  if (fam === 6) {
    // IPv4-mapped forms are never needed to reach a public site
    if (mappedV4(a)) return false;
    return !blocked.check(a, "ipv6");
  }
  return false;
}

export class FetchError extends Error {}

export interface FetchOptions {
  maxBytes: number;
  accept: string;
  /** Tests only: allow loopback/private addresses and any port. */
  allowPrivate?: boolean;
  timeoutMs?: number;
}

export interface Fetched {
  url: string;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

const UA = "Mozilla/5.0 (compatible; HirobaBot/1.0; link preview)";

function oneRequest(u: URL, o: FetchOptions, deadline: number): Promise<{ status: number; location?: string; contentType: string; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const lookup: import("node:net").LookupFunction = (hostname, opts, cb) => {
      dnsLookup(hostname, { all: true, verbatim: true }, (err, list) => {
        if (err) return cb(err, "", 4);
        const addrs = (list as { address: string; family: number }[]).filter((a) => o.allowPrivate || isPublicAddress(a.address));
        // every address must be public: a name mixing public and private ones is refused
        if (!addrs.length || addrs.length !== list.length) return cb(new FetchError("blocked address"), "", 4);
        if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, l: typeof addrs) => void)(null, addrs);
        else cb(null, addrs[0]!.address, addrs[0]!.family);
      });
    };
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      u,
      {
        method: "GET",
        lookup,
        headers: { "User-Agent": UA, Accept: o.accept, "Accept-Language": "ja,en;q=0.8" },
        timeout: Math.max(1, deadline - Date.now()),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ status, location: res.headers.location, contentType, body: Buffer.alloc(0), truncated: false });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          if (truncated) return;
          size += c.length;
          if (size > o.maxBytes) {
            truncated = true;
            chunks.push(c.subarray(0, c.length - (size - o.maxBytes)));
            res.destroy();
            resolve({ status, contentType, body: Buffer.concat(chunks), truncated });
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status, contentType, body: Buffer.concat(chunks), truncated }));
        res.on("error", (e) => (truncated ? undefined : reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new FetchError("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/** GET a public http(s) URL with the checks above. */
export async function safeFetch(raw: string, o: FetchOptions): Promise<Fetched> {
  const deadline = Date.now() + (o.timeoutMs ?? 6000);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchError("bad url");
  }
  for (let hop = 0; hop <= 4; hop++) {
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchError("bad protocol");
    if (u.username || u.password) throw new FetchError("credentials in url");
    if (!o.allowPrivate && u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")))
      throw new FetchError("bad port");
    const host = u.hostname.replace(/^\[|\]$/g, "");
    // literal IPs skip DNS (and so our lookup): check them here
    if (isIP(host) && !o.allowPrivate && !isPublicAddress(host)) throw new FetchError("blocked address");
    if (!isIP(host) && (host === "localhost" || host.endsWith(".localhost")) && !o.allowPrivate) throw new FetchError("blocked address");
    const r = await oneRequest(u, o, deadline);
    if (r.location) {
      try {
        u = new URL(r.location, u);
      } catch {
        throw new FetchError("bad redirect");
      }
      continue;
    }
    if (r.status < 200 || r.status >= 300) throw new FetchError(`status ${r.status}`);
    return { url: u.toString(), contentType: r.contentType, body: r.body, truncated: r.truncated };
  }
  throw new FetchError("too many redirects");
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
