/**
 * Embed widget: which URLs may be shown inside an iframe (D29).
 *
 * Everything else is shown as a link card built from a server-side preview
 * (/api/og), never framed: an arbitrary page in an iframe could imitate the
 * board's UI or ask for passwords.
 */

/** Hosts framed by the built-in providers below (also what the CSP's frame-src needs). */
export const BUILTIN_FRAME_ORIGINS = ["https://www.youtube-nocookie.com", "https://player.vimeo.com", "https://www.google.com"];

const YT_ID = /^[\w-]{11}$/;

function seconds(t: string | null): number {
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * The URL to put in an iframe for `raw`, or null when it must be a link card.
 * `extraHosts` are the instance's EMBED_ALLOWED_HOSTS: pages on them (or their
 * subdomains) are framed as they are.
 */
export function embedFrameUrl(raw: string, extraHosts: readonly string[] = []): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();

  // YouTube → the privacy-enhanced player
  let yt: string | null = null;
  if (host === "youtu.be") yt = u.pathname.slice(1).split("/")[0] ?? null;
  else if (hostIs(host, "youtube.com") || hostIs(host, "youtube-nocookie.com")) {
    if (u.pathname === "/watch") yt = u.searchParams.get("v");
    else {
      const m = /^\/(?:embed|shorts|live)\/([^/?#]+)/.exec(u.pathname);
      if (m) yt = m[1]!;
    }
  }
  if (yt !== null) {
    if (!YT_ID.test(yt)) return null;
    const start = seconds(u.searchParams.get("t") ?? u.searchParams.get("start"));
    return `https://www.youtube-nocookie.com/embed/${yt}${start ? `?start=${start}` : ""}`;
  }

  // Vimeo
  if (hostIs(host, "vimeo.com")) {
    const m = /^\/(?:video\/)?(\d{1,12})(?:\/([\da-f]{1,20}))?\/?$/.exec(u.pathname);
    if (!m) return null;
    return `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : u.searchParams.get("h") ? `?h=${encodeURIComponent(u.searchParams.get("h")!)}` : ""}`;
  }

  // Google Maps: only the "embed a map" URLs (the share dialog's <iframe> code)
  if (host === "www.google.com" && u.pathname === "/maps/embed") return `https://www.google.com/maps/embed${u.search}`;

  if (u.protocol === "https:" && extraHosts.some((h) => h && hostIs(host, h.toLowerCase()))) return u.toString();
  return null;
}

/** Parse EMBED_ALLOWED_HOSTS ("a.example, b.example"). */
export function parseHostList(v: string | undefined): string[] {
  return (v ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter((h) => /^[a-z0-9.-]+$/.test(h) && h.includes("."));
}

export const isHttpUrl = (u: string) => /^https?:\/\/[^\s/]+/i.test(u);
