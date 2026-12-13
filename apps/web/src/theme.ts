/**
 * The screen's colours (M10, D72): "system" (the device's setting, the default), light or dark.
 * Logged-in people keep their choice in their account (every device), others on the device.
 * The choice becomes <html data-theme="light|dark">; styles.css switches its colours on it.
 */
import { useEffect, useSyncExternalStore } from "react";
import { settingsApi, type ThemePref } from "./api.ts";

const KEY = "hiroba:theme";
const listeners = new Set<() => void>();
let pref: ThemePref = readLocal();

function readLocal(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

/** light or dark, after "system" is looked up */
export function resolvedTheme(p: ThemePref = pref): "light" | "dark" {
  return p === "system" ? (media?.matches ? "dark" : "light") : p;
}

function apply() {
  const t = resolvedTheme();
  document.documentElement.dataset.theme = t;
  document.documentElement.style.colorScheme = t;
  listeners.forEach((l) => l());
}

media?.addEventListener?.("change", () => pref === "system" && apply());
apply();

/** Set the choice; `save` also stores it in the account. */
export function setThemePref(p: ThemePref, save: boolean) {
  pref = p;
  try {
    if (p === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    /* private mode */
  }
  apply();
  if (save) void settingsApi.put({ theme: p }).catch(() => {});
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The current choice and what it resolves to. */
export function useTheme(): { pref: ThemePref; theme: "light" | "dark" } {
  const p = useSyncExternalStore(subscribe, () => pref);
  const t = useSyncExternalStore(subscribe, () => resolvedTheme());
  return { pref: p, theme: t };
}

/** Follow the account's choice once someone is logged in. */
export function useAccountTheme(accountPref: ThemePref | undefined) {
  useEffect(() => {
    if (accountPref && accountPref !== pref) setThemePref(accountPref, false);
  }, [accountPref]);
}
