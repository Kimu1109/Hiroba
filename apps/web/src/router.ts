/** Minimal History-API router (a handful of routes does not need a library). */
import { useEffect, useState } from "react";
import { appPath, appUrl } from "./base.ts";

const listeners = new Set<() => void>();

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  // "to" is a path inside the app ("/b/1"); the address bar gets the base too
  if (opts.replace) history.replaceState(null, "", appUrl(to));
  else history.pushState(null, "", appUrl(to));
  listeners.forEach((l) => l());
  // the open board follows a new "#…" (a notification for the board on screen)
  window.dispatchEvent(new Event("hiroba:navigate"));
}

export function usePath(): string {
  const [path, setPath] = useState(() => appPath());
  useEffect(() => {
    const update = () => setPath(appPath());
    listeners.add(update);
    window.addEventListener("popstate", update);
    return () => {
      listeners.delete(update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return path;
}

/** "/b/:id" against "/b/abc" -> { id: "abc" } */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/");
  const s = path.split("/");
  if (p.length !== s.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i]!.startsWith(":")) out[p[i]!.slice(1)] = decodeURIComponent(s[i]!);
    else if (p[i] !== s[i]) return null;
  }
  return out;
}

/** <a> that navigates without a page load. */
export function linkProps(to: string) {
  return {
    href: appUrl(to),
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to);
    },
  };
}
