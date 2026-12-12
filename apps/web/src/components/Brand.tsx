/** The site's name and logo (M8, D62), and the accent colour and favicon applied to the page. */
import { useEffect } from "react";
import { PALETTE } from "@hiroba/shared";
import { useAuth } from "../auth.tsx";
import { appUrl } from "../base.ts";
import type { Branding } from "../api.ts";

export const DEFAULT_BRANDING: Branding = { siteName: "", logo: null, favicon: null, accent: null, header: { text: "", links: [] }, footer: { text: "", links: [] } };

export function useBranding(): Branding {
  return useAuth().config?.branding ?? DEFAULT_BRANDING;
}

/** "Hiroba", or the site's own name and logo. */
export function Brand({ large }: { large?: boolean }) {
  const b = useBranding();
  const name = b.siteName || "Hiroba";
  return (
    <span className={`brand-mark${large ? " large" : ""}`}>
      {b.logo && <img src={appUrl(`${b.logo}/256`)} alt="" className="brand-logo" />}
      <span>{name}</span>
    </span>
  );
}

/** Applies the accent colour and favicon (once the server's settings are known). */
export function BrandingEffects() {
  const b = useBranding();
  useEffect(() => {
    const c = PALETTE.find((p) => p.id === b.accent);
    if (c) document.documentElement.style.setProperty("--accent", c.strong);
    else document.documentElement.style.removeProperty("--accent");
  }, [b.accent]);
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!b.favicon) return void link?.remove();
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = appUrl(`${b.favicon}/256`);
  }, [b.favicon]);
  return null;
}

/** The site's header or footer on public pages: a short text and links. */
export function SiteBar({ which }: { which: "header" | "footer" }) {
  const bar = useBranding()[which];
  if (!bar.text && !bar.links.length) return null;
  return (
    <div className={`site-bar site-${which}`}>
      {bar.text && <span>{bar.text}</span>}
      {bar.links.map((l, i) => (
        <a key={i} href={l.url.startsWith("/") ? appUrl(l.url) : l.url} {...(l.url.startsWith("/") ? {} : { target: "_blank", rel: "noopener noreferrer" })}>
          {l.label}
        </a>
      ))}
    </div>
  );
}
