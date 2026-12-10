/**
 * Outgoing HTTP to addresses users typed in (link previews, CalDAV servers):
 * the SSRF rules live here so every caller gets them.
 *
 *  - only http(s), on ports 80/443;
 *  - every address the name resolves to must be public (no loopback, private,
 *    link-local, CGNAT, multicast, documentation, IPv4-mapped/NAT64 forms...),
 *    and the connection is made to the address that was checked (no DNS
 *    rebinding between check and connect);
 *  - redirects are followed by hand (max 4), each one checked again;
 *  - timeouts and size caps.
 */
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";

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

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  maxBytes: number;
  /** Tests only: allow loopback/private addresses and any port. */
  allowPrivate?: boolean;
  timeoutMs?: number;
}

export interface Response {
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

export const USER_AGENT = "Mozilla/5.0 (compatible; HirobaBot/1.0)";

function oneRequest(u: URL, o: RequestOptions, deadline: number): Promise<Omit<Response, "url"> & { location?: string }> {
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
        method: o.method ?? "GET",
        lookup,
        headers: { "User-Agent": USER_AGENT, ...o.headers, ...(o.body !== undefined ? { "Content-Length": String(Buffer.byteLength(o.body)) } : {}) },
        timeout: Math.max(1, deadline - Date.now()),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ status, headers: res.headers, location: res.headers.location, contentType, body: Buffer.alloc(0), truncated: false });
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
            resolve({ status, headers: res.headers, contentType, body: Buffer.concat(chunks), truncated });
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status, headers: res.headers, contentType, body: Buffer.concat(chunks), truncated }));
        res.on("error", (e) => (truncated ? undefined : reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new FetchError("timeout")));
    req.on("error", reject);
    req.end(o.body);
  });
}

/**
 * One request to a public http(s) URL with the checks above. Redirects are
 * followed (307/308 keep the method and body; 301-303 turn a POST into a GET,
 * like browsers). Any status is returned: callers decide what is an error.
 */
export async function safeRequest(raw: string, o: RequestOptions): Promise<Response> {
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
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && o.method === "POST")) o = { ...o, method: "GET", body: undefined };
      continue;
    }
    const { location: _ignored, ...rest } = r;
    void _ignored;
    return { url: u.toString(), ...rest };
  }
  throw new FetchError("too many redirects");
}

