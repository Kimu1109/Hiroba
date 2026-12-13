/** Server configuration from environment variables (see .env.example). */
import { resolve } from "node:path";
import { parseHostList } from "@hiroba/shared";
import { basePathOf } from "./base.ts";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Shown on the login button: "<name> でログイン" */
  name: string;
  scopes: string;
  /** Create accounts for people the provider lets in (default true). */
  allowSignup: boolean;
}

export interface Config {
  port: number;
  host: string;
  /** Public address, e.g. https://hiroba.example.com or https://example.com/hiroba (invite URLs, the Origin check). */
  publicUrl: string;
  /** The path part of publicUrl ("" at the root, else e.g. "/hiroba"): every page, API and asset lives under it (D52). */
  basePath: string;
  /** postgres://... (a PostgreSQL server) or pglite:<dir> (built in, no server); default pglite:DATA_DIR/db */
  databaseUrl: string;
  /** Where uploaded images are stored. */
  dataDir: string;
  /** Built web app to serve; empty = API only (dev uses Vite). */
  webDist: string;
  allowSignup: boolean;
  maxUploadMb: number;
  /** Largest board archive accepted by import (IMPORT_MAX_MB). */
  maxImportMb: number;
  /** Optional separate origin for images (D12), e.g. https://assets.example.com */
  assetsUrl: string;
  /** Send cookies with the Secure flag (on whenever PUBLIC_URL is https). */
  secureCookies: boolean;
  log: boolean;
  /** Secret for hashing IPs and encrypting stored credentials; generated and kept in the DB when empty. */
  appSecret: string;
  /** Words refused in guest display names (NG_WORDS, comma separated). */
  ngWords: string[];
  /** Extra hosts whose pages the embed widget may show in an iframe (EMBED_ALLOWED_HOSTS). */
  embedHosts: string[];
  /** Single sign-on with an OpenID Connect provider (D31); null = off. */
  oidc: OidcConfig | null;
  /** Google Calendar sync (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET); null = off. */
  google: { clientId: string; clientSecret: string } | null;
  /** plugin catalogs offered on the admin page until the admin edits the list (PLUGIN_CATALOGS, comma separated) */
  pluginCatalogs: string[];
  /** "bundled": the web fonts shipped with the app (D58); "system": the device's fonts only (FONTS=system) */
  fonts: "bundled" | "system";
  /** template catalogs offered on the admin page until the admin edits the list (TEMPLATE_CATALOGS, comma separated) */
  templateCatalogs: string[];
  /** Email notifications (D68): smtp:// or smtps://user:pass@host:port (SMTP_URL); empty = no email */
  smtpUrl: string;
  /** the sender (MAIL_FROM), e.g. "Hiroba <hiroba@example.com>" */
  mailFrom: string;
  /** Tests only (never from the environment): */
  /** a nodemailer transport to use instead of SMTP_URL */
  mailTransport?: object;
  /** wait before emailing a notification (ms, default 5 minutes) and between mails about one board (default 10 minutes) */
  mailDelays?: { first: number; perBoard: number };
  /** let link previews and CalDAV reach loopback / private addresses */
  allowPrivateFetch?: boolean;
  /** talk to a fake Google */
  googleEndpoints?: { auth: string; token: string; api: string };
  /** how often linked calendars are pulled (ms); 0 = never on a timer */
  calendarPollMs?: number;
  /** wait before pushing board edits (ms); -1 = only when asked */
  calendarPushDelayMs?: number;
  /** ask Google for push notifications (needs a public https PUBLIC_URL; tests turn it on by hand) */
  googleWebhooks?: boolean;
}

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
  // no DATABASE_URL: the built-in database (PGlite) keeps its files in DATA_DIR/db
  const databaseUrl = env.DATABASE_URL || `pglite:${resolve(env.DATA_DIR ?? "./data", "db")}`;
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    publicUrl,
    basePath: basePathOf(publicUrl),
    databaseUrl,
    dataDir: resolve(env.DATA_DIR ?? "./data"),
    webDist: env.WEB_DIST ? resolve(env.WEB_DIST) : "",
    allowSignup: bool(env.ALLOW_SIGNUP, false),
    maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 20),
    maxImportMb: Number(env.IMPORT_MAX_MB ?? 200),
    assetsUrl: (env.ASSETS_URL ?? "").replace(/\/$/, ""),
    secureCookies: bool(env.SECURE_COOKIES, publicUrl.startsWith("https://")),
    log: bool(env.LOG, true),
    appSecret: env.APP_SECRET ?? "",
    embedHosts: parseHostList(env.EMBED_ALLOWED_HOSTS),
    pluginCatalogs: (env.PLUGIN_CATALOGS ?? "").split(",").map((u) => u.trim()).filter((u) => /^https:\/\//.test(u)),
    fonts: env.FONTS === "system" ? "system" : "bundled",
    templateCatalogs: (env.TEMPLATE_CATALOGS ?? "").split(",").map((u) => u.trim()).filter((u) => /^https:\/\//.test(u)),
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : null,
    oidc:
      env.OIDC_ISSUER && env.OIDC_CLIENT_ID
        ? {
            issuer: env.OIDC_ISSUER,
            clientId: env.OIDC_CLIENT_ID,
            clientSecret: env.OIDC_CLIENT_SECRET ?? "",
            name: env.OIDC_NAME || "SSO",
            scopes: env.OIDC_SCOPES || "openid email profile",
            allowSignup: bool(env.OIDC_ALLOW_SIGNUP, true),
          }
        : null,
    smtpUrl: /^smtps?:\/\//i.test(env.SMTP_URL ?? "") ? env.SMTP_URL! : "",
    mailFrom: env.MAIL_FROM || `Hiroba <hiroba@${new URL(publicUrl).hostname}>`,
    ngWords: (env.NG_WORDS ?? "").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean),
  };
}
