/**
 * The Hiroba server: one process, one port.
 *   /api/*      REST API (JSON)
 *   /assets/*   uploaded images
 *   /sync       WebSocket (Yjs via Hocuspocus)
 *   /*          the built web app (when WEB_DIST is set)
 */
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { WebSocketServer, type WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { appHtml, stripBase } from "./base.ts";
import { Auth, SESSION_COOKIE } from "./auth.ts";
import type { Config } from "./config.ts";
import { Db } from "./db.ts";
import { HttpError } from "./http.ts";
import { createSync, type Sync } from "./sync.ts";
import { Secrets } from "./secrets.ts";
import { Guests, GUEST_COOKIE, type Guest } from "./guests.ts";
import { guestRoutes } from "./routes/guest.ts";
import { moderationRoutes } from "./routes/moderation.ts";
import { adminRoutes, allowSignupFrom } from "./routes/admin.ts";
import { authRoutes } from "./routes/auth.ts";
import { boardRoutes } from "./routes/boards.ts";
import { assetRoutes } from "./routes/assets.ts";
import { historyRoutes } from "./routes/history.ts";
import { chatRoutes } from "./routes/chat.ts";
import { calendarRoutes } from "./routes/calendar.ts";
import { publicRoutes } from "./routes/public.ts";
import { embedRoutes } from "./routes/embed.ts";
import { transferRoutes } from "./routes/transfer.ts";
import { oidcRoutes } from "./routes/oidc.ts";
import { templateRoutes } from "./routes/templates.ts";
import { replyRoutes } from "./routes/replies.ts";
import { migrateComments } from "./comment-migration.ts";
import { publishRoutes } from "./routes/publish.ts";
import { pluginRoutes } from "./routes/plugins.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { noteRoutes } from "./routes/notes.ts";
import { linkRoutes } from "./routes/links.ts";
import { templateCatalogRoutes } from "./routes/template-catalog.ts";
import { brandingOf, brandingRoutes } from "./routes/branding.ts";
import { calendarLinkRoutes } from "./routes/calendar-links.ts";
import { togetherRoutes } from "./routes/together.ts";
import { emailRoutes } from "./routes/email.ts";
import { Mailer } from "./mailer.ts";
import { CalendarSync } from "./calsync/engine.ts";
import { BUILTIN_FRAME_ORIGINS } from "@hiroba/shared";

export interface HirobaServer {
  app: FastifyInstance;
  db: Db;
  auth: Auth;
  guests: Guests;
  secrets: Secrets;
  sync: Sync;
  calendars: CalendarSync;
  mailer: Mailer;
  close(): Promise<void>;
}

export async function buildServer(config: Config): Promise<HirobaServer> {
  const db = await Db.connect(config.databaseUrl);
  const applied = await db.migrate();
  const auth = new Auth(db);
  const secrets = await Secrets.load(db, config.appSecret);
  const guests = new Guests(db, config.ngWords);

  const app = Fastify({
    logger: config.log ? { level: "info" } : false,
    trustProxy: true, // behind Caddy, nginx or Apache: req.ip is the client address
    bodyLimit: 1024 * 1024,
    // signed tokens in email links (D68) are longer than the default 100
    routerOptions: { maxParamLength: 2048 },
    // under a path (PUBLIC_URL=https://example.com/hiroba): route "<base>/x" as "/x" (D52)
    rewriteUrl: (req) => stripBase(req.url ?? "/", config.basePath),
  });
  if (applied.length) app.log.info({ applied }, "database migrated");
  // D78: comments become members-only replies (once; before any board is opened)
  const movedComments = await migrateComments(db);
  if (movedComments) app.log.info({ replies: movedComments }, "comments moved to replies");

  const sync = createSync(db, auth, guests, secrets, (msg, extra) => app.log.warn(extra ?? {}, msg));
  const mailer = new Mailer(db, config, secrets, (msg, extra) => app.log.warn(extra ?? {}, msg));
  const calendars = new CalendarSync(db, secrets, config, (boardId, calendarId) => sync.broadcast(boardId, { type: "calendar", calendarId }));

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 2 } });

  app.decorateRequest("user", null);
  app.decorateRequest("guest", null);
  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/api/")) return;
    req.user = await auth.userFromToken(req.cookies[SESSION_COOKIE]);
    // a guest identity only matters when not logged in
    req.guest = req.user ? null : await guests.fromToken(req.cookies[GUEST_COOKIE]);
  });

  // CSRF: state-changing API calls must carry a custom header, which a
  // cross-site form or <img> cannot send (and cross-origin fetch would need CORS).
  app.addHook("preHandler", async (req) => {
    // (Google's push notifications cannot send our header: they carry a secret channel token instead;
    // mail clients' one-click unsubscribe neither: the signed link is its own permission)
    if (req.url.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers["x-hiroba"] !== "1" && req.url !== "/api/calendar/google/notify" && !req.url.startsWith("/api/email/unsubscribe/")) {
      throw new HttpError(403, "csrf", "missing X-Hiroba header");
    }
  });

  const csp = [
    "default-src 'self'",
    `img-src 'self' data: blob: https:${config.assetsUrl ? ` ${config.assetsUrl}` : ""}`,
    "connect-src 'self' ws: wss:",
    `frame-src 'self' ${[...BUILTIN_FRAME_ORIGINS, ...config.embedHosts.flatMap((h) => [`https://${h}`, `https://*.${h}`])].join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
  app.addHook("onSend", async (req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    if (!req.url.startsWith("/assets/") && !req.url.startsWith("/og/") && !req.url.startsWith("/plugins/")) reply.header("Content-Security-Policy", csp);
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: "bad_request", message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: "internal", message: "サーバーでエラーが発生しました" });
  });

  app.get("/healthz", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });

  app.get("/api/admin/stats", async (req) => {
    if (!req.user?.isAdmin) throw new HttpError(403, "forbidden");
    const s = [...sync.stats.checkMicros].sort((a, b) => a - b);
    const pct = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
    return {
      openBoards: sync.hocuspocus.documents.size,
      connections: sync.hocuspocus.getConnectionsCount(),
      accepted: sync.stats.accepted,
      rejected: sync.stats.rejected,
      checkMicros: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) },
      memoryMB: Math.round(process.memoryUsage().rss / 1e6),
      lastRejections: sync.stats.lastRejections.slice(0, 10),
    };
  });

  const pages = publicRoutes(app, db, sync, config, secrets);
  authRoutes(app, auth, config, db, async () => (await pages.topBoard())?.slug ?? null, allowSignupFrom(db, config), (id) => sync.closeUserEverywhere(id));
  adminRoutes(app, db, auth, sync, config);
  guestRoutes(app, guests, secrets, config);
  const replies = replyRoutes(app, db, sync, secrets, config);
  moderationRoutes(app, db, sync, secrets, replies);
  boardRoutes(app, db, sync, config, secrets);
  assetRoutes(app, db, config);
  historyRoutes(app, db, sync);
  chatRoutes(app, db, sync, secrets);
  togetherRoutes(app, db, sync, secrets);
  calendarRoutes(app, db, sync, calendars);
  calendarLinkRoutes(app, db, calendars, config, sync);
  embedRoutes(app, db, config);
  const archives = transferRoutes(app, db, sync, config);
  templateCatalogRoutes(app, db, config, archives);
  templateRoutes(app, db, sync);
  publishRoutes(app, db, sync, secrets);
  pluginRoutes(app, db, config);
  notificationRoutes(app, db);
  noteRoutes(app, db, sync);
  linkRoutes(app, db, sync, secrets);
  brandingRoutes(app, db, config);
  oidcRoutes(app, db, auth, config);
  emailRoutes(app, db, auth, secrets, mailer);

  // ---- web app ----
  const dist = config.webDist && existsSync(join(config.webDist, "index.html")) ? config.webDist : "";
  // index.html with its file paths and base filled in (re-read each time, so a rebuild shows up)
  const sendApp = async (reply: FastifyReply) =>
    reply
      .header("Content-Type", "text/html; charset=utf-8")
      .header("Cache-Control", "no-cache")
      .send(appHtml(await readFile(join(dist, "index.html"), "utf8"), config.basePath, config.fonts, await brandingOf(db)));
  if (dist) {
    // wildcard: look files up per request, so a rebuild while running is served correctly
    await app.register(fastifyStatic, { root: dist, prefix: "/", wildcard: true, index: false });
    // "/" is a directory to the static plugin (it would answer 403); it is the app's entry page
    app.route({
      method: ["GET", "HEAD"],
      url: "/",
      handler: async (_req, reply) => {
        if (await pages.sendTop(reply)) return reply; // the admin's top board (D13)
        return sendApp(reply);
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    // client-side routes get index.html; a missing script or API path is a real 404
    const isApp = (req.method === "GET" || req.method === "HEAD") && !/^\/(api|assets|static|sync|healthz)(\/|$)/.test(req.url);
    // app screens (boards, invites, login) are not for search engines; public pages (/s/...) are served above
    if (dist && isApp) return sendApp(reply.header("X-Robots-Tag", "noindex"));
    return reply.code(404).send({ error: "not_found" });
  });

  // ---- WebSocket: /sync ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  const publicHost = new URL(config.publicUrl).host;
  app.server.on("upgrade", (req: IncomingMessage, socket, head) => {
    req.url = stripBase(req.url ?? "/", config.basePath);
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/sync") return socket.destroy();
    // Cross-Site WebSocket Hijacking: browsers attach cookies to cross-origin
    // WebSocket requests, so only accept our own origin.
    const origin = req.headers.origin;
    const originHost = origin ? safeHost(origin) : null;
    if (origin && originHost !== req.headers.host && originHost !== publicHost) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws, req));
  });

  function attach(ws: WebSocket, req: IncomingMessage) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    // the client address for bans and lockouts (behind Caddy: the first X-Forwarded-For hop);
    // set by us, never taken from the client as-is
    const fwd = typeof req.headers["x-forwarded-for"] === "string" ? req.headers["x-forwarded-for"].split(",")[0]!.trim() : "";
    headers.set("x-hiroba-ip", fwd || req.socket.remoteAddress || "unknown");
    const request = new Request(`http://localhost${req.url}`, { headers });
    const conn = sync.hocuspocus.handleConnection(ws as never, request);
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 25_000);
    ws.on("pong", () => {
      alive = true;
      conn.touch();
    });
    ws.on("message", (data: Buffer) => conn.handleMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
    ws.on("close", (code, reason) => {
      clearInterval(ping);
      conn.handleClose({ code, reason: reason.toString() });
    });
    ws.on("error", () => ws.terminate());
  }

  // housekeeping
  const purge = setInterval(() => auth.purgeExpired().catch(() => {}), 6 * 3600_000);
  // links of boards never read yet (from before M7, imports, templates): now and every 10 minutes
  const indexLinks = () => sync.indexPendingLinks().catch((e) => app.log.warn(e, "indexing board links failed"));
  void indexLinks();
  const linkTimer = setInterval(indexLinks, 10 * 60_000);
  calendars.start();
  mailer.start();
  // rows of deleted widgets (reactions, votes, dots) once they have stayed deleted for 10 minutes (D73)
  const sweepTimer = setInterval(() => void sync.sweepDeleted().catch((e) => app.log.warn(e, "sweeping deleted widgets failed")), 60_000);

  return {
    app,
    db,
    auth,
    guests,
    secrets,
    sync,
    calendars,
    mailer,
    async close() {
      clearInterval(purge);
      clearInterval(sweepTimer);
      mailer.stop();
      clearInterval(linkTimer);
      await calendars.stop();
      // 1. save every open board now (edits may be waiting in the save debounce)
      await sync.storeAll();
      // 2. drop clients; Hocuspocus stores and unloads each board as its last connection leaves
      for (const ws of wss.clients) ws.terminate();
      const t0 = Date.now();
      while (sync.hocuspocus.documents.size > 0 && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 20));
      // 3. only then stop HTTP and the database pool
      await app.close();
      await db.close();
    },
  };
}

function safeHost(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}
