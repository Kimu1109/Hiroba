/**
 * The Hiroba server: one process, one port.
 *   /api/*      REST API (JSON)
 *   /assets/*   uploaded images
 *   /sync       WebSocket (Yjs via Hocuspocus)
 *   /*          the built web app (when WEB_DIST is set)
 */
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { WebSocketServer, type WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Auth, SESSION_COOKIE } from "./auth.ts";
import type { Config } from "./config.ts";
import { Db } from "./db.ts";
import { HttpError } from "./http.ts";
import { createSync, type Sync } from "./sync.ts";
import { authRoutes } from "./routes/auth.ts";
import { boardRoutes } from "./routes/boards.ts";
import { assetRoutes } from "./routes/assets.ts";
import { historyRoutes } from "./routes/history.ts";
import { chatRoutes } from "./routes/chat.ts";
import { calendarRoutes } from "./routes/calendar.ts";
import { publicRoutes } from "./routes/public.ts";

export interface HirobaServer {
  app: FastifyInstance;
  db: Db;
  auth: Auth;
  sync: Sync;
  close(): Promise<void>;
}

export async function buildServer(config: Config): Promise<HirobaServer> {
  const db = new Db(config.databaseUrl);
  const applied = await db.migrate();
  const auth = new Auth(db);

  const app = Fastify({
    logger: config.log ? { level: "info" } : false,
    trustProxy: true, // behind Caddy: req.ip is the client address
    bodyLimit: 1024 * 1024,
  });
  if (applied.length) app.log.info({ applied }, "database migrated");

  const sync = createSync(db, auth, (msg, extra) => app.log.warn(extra ?? {}, msg));

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 2 } });

  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    req.user = req.url.startsWith("/api/") ? await auth.userFromToken(req.cookies[SESSION_COOKIE]) : null;
  });

  // CSRF: state-changing API calls must carry a custom header, which a
  // cross-site form or <img> cannot send (and cross-origin fetch would need CORS).
  app.addHook("preHandler", async (req) => {
    if (req.url.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers["x-hiroba"] !== "1") {
      throw new HttpError(403, "csrf", "missing X-Hiroba header");
    }
  });

  const csp = [
    "default-src 'self'",
    `img-src 'self' data: blob: https:${config.assetsUrl ? ` ${config.assetsUrl}` : ""}`,
    "connect-src 'self' ws: wss:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
  app.addHook("onSend", async (req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    if (!req.url.startsWith("/assets/")) reply.header("Content-Security-Policy", csp);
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

  const pages = publicRoutes(app, db, sync, config);
  authRoutes(app, auth, config, db, async () => (await pages.topBoard())?.slug ?? null);
  boardRoutes(app, db, sync, config);
  assetRoutes(app, db, config);
  historyRoutes(app, db, sync);
  chatRoutes(app, db, sync);
  calendarRoutes(app, db, sync);

  // ---- web app ----
  const dist = config.webDist && existsSync(join(config.webDist, "index.html")) ? config.webDist : "";
  if (dist) {
    // wildcard: look files up per request, so a rebuild while running is served correctly
    await app.register(fastifyStatic, { root: dist, prefix: "/", wildcard: true, index: false });
    // "/" is a directory to the static plugin (it would answer 403); it is the app's entry page
    app.route({
      method: ["GET", "HEAD"],
      url: "/",
      handler: async (_req, reply) => {
        if (await pages.sendTop(reply)) return reply; // the admin's top board (D13)
        return reply.header("Cache-Control", "no-cache").sendFile("index.html");
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    // client-side routes get index.html; a missing script or API path is a real 404
    const isApp = (req.method === "GET" || req.method === "HEAD") && !/^\/(api|assets|static|sync|healthz)(\/|$)/.test(req.url);
    // app screens (boards, invites, login) are not for search engines; public pages (/s/...) are served above
    if (dist && isApp) return reply.header("Cache-Control", "no-cache").header("X-Robots-Tag", "noindex").sendFile("index.html");
    return reply.code(404).send({ error: "not_found" });
  });

  // ---- WebSocket: /sync ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  const publicHost = new URL(config.publicUrl).host;
  app.server.on("upgrade", (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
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

  return {
    app,
    db,
    auth,
    sync,
    async close() {
      clearInterval(purge);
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
