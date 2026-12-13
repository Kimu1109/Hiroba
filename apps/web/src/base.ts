/**
 * The path the app is served under ("" at the root, else e.g. "/hiroba", D52).
 * The server writes it into index.html; the dev server (Vite) serves at the root.
 * Paths inside the app ("/b/<id>", "/api/...") are written without it: these
 * helpers add it where a URL leaves the app (links, fetch, WebSocket, windows).
 */
export const BASE = typeof document === "undefined" ? "" : document.querySelector<HTMLMetaElement>('meta[name="hiroba-base"]')?.content.replace(/\/+$/, "") ?? "";

/** "/api/x" -> "/hiroba/api/x". Leaves full URLs ("https://...", "data:") alone. */
export const appUrl = (path: string) => (path.startsWith("/") && !path.startsWith("//") ? BASE + path : path);

/** "https://example.com/hiroba/b/1" for "/b/1": for copying and sharing. */
export const absUrl = (path: string) => location.origin + appUrl(path);

/** The current path inside the app: "/hiroba/b/1" -> "/b/1". */
export function appPath(pathname = location.pathname): string {
  if (!BASE) return pathname;
  if (pathname === BASE) return "/";
  return pathname.startsWith(`${BASE}/`) ? pathname.slice(BASE.length) : pathname;
}
