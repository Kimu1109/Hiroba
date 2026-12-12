/**
 * Serving under a path (PUBLIC_URL=https://example.com/hiroba, D52).
 *
 * The routes are written for "/": a request for "<base>/..." has the base
 * taken off before routing. A request without it is served as is, so a
 * reverse proxy may pass the path on whole (nginx `proxy_pass http://app:3000;`)
 * or strip it (`proxy_pass http://app:3000/;`), and the container's health
 * check keeps working on /healthz.
 */

/** "/hiroba/b/1?x" -> "/b/1?x"; "/hiroba" -> "/"; anything else unchanged. */
export function stripBase(url: string, base: string): string {
  if (!base || !url.startsWith(base)) return url;
  const rest = url.slice(base.length);
  if (rest === "") return "/";
  if (rest[0] === "/") return rest;
  if (rest[0] === "?") return `/${rest}`;
  return url; // "/hirobax": another path
}

/** The path part of PUBLIC_URL without a trailing slash ("" at the root). */
export function basePathOf(publicUrl: string): string {
  const path = new URL(publicUrl).pathname.replace(/\/+$/, "");
  if (!/^(\/[A-Za-z0-9._~-]+)*$/.test(path)) throw new Error(`PUBLIC_URL: the path "${path}" may only use letters, digits and . _ ~ -`);
  return path;
}

/**
 * The web app's index.html for this server: its files are referenced relative
 * to the page ("./static/..."), which breaks on deeper paths such as /b/<id>, so
 * point them at the base; and tell the app its base (a <meta>, since the CSP
 * allows no inline script).
 */
export function appHtml(
  html: string,
  base: string,
  fonts: "bundled" | "system" = "bundled",
  brand: { siteName: string; favicon: string | null } = { siteName: "", favicon: null },
): string {
  const head = [
    `<meta name="hiroba-base" content="${base}">`,
    fonts === "system" ? `<meta name="hiroba-fonts" content="system">` : "",
    // the site's favicon (D62): an uploaded image, served like any other
    brand.favicon && /^\/assets\/[0-9a-f]{64}$/.test(brand.favicon) ? `<link rel="icon" href="${base}${brand.favicon}/256">` : "",
  ].filter(Boolean);
  let out = html.replace(/(src|href)="\.\/static\//g, `$1="${base}/static/`).replace("<head>", `<head>\n    ${head.join("\n    ")}`);
  // the site's name as the default page title (public pages put the board's title in its place)
  if (brand.siteName) out = out.replace("<title>Hiroba</title>", `<title>${brand.siteName.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</title>`);
  return out;
}
