/**
 * M0 board server: Hocuspocus + BoardGuard (shadow-doc write validation).
 *
 * Auth is a development stub: the token is "dev:<role>:<userId>".
 * Persistence is optional: one binary Yjs state file per board.
 */
import { Server, type Connection } from "@hocuspocus/server";
import * as Y from "yjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BoardGuard,
  DEFAULT_GUEST_POLICY,
  getMetaMap,
  type Actor,
  type Role,
} from "@hiroba/shared";

export interface BoardServerOptions {
  port?: number;
  /** Directory for board state files. Omit for in-memory only. */
  dataDir?: string;
  log?: boolean;
}

interface Ctx {
  actor: Actor;
}

const ROLES: Role[] = ["owner", "editor", "viewer", "guest"];

export function parseDevToken(token: string): Actor {
  const [scheme, role, userId] = token.split(":");
  if (scheme !== "dev" || !ROLES.includes(role as Role) || !userId || !/^[\w-]{1,64}$/.test(userId)) {
    throw new Error("invalid token");
  }
  return { role: role as Role, userId };
}

export interface GuardStats {
  accepted: number;
  rejected: number;
  /** check() durations in microseconds (most recent 10k). */
  checkMicros: number[];
  lastRejections: { board: string; user: string; reason: string; at: number }[];
}

export function createBoardServer(opts: BoardServerOptions = {}) {
  const guards = new Map<string, BoardGuard>();
  const stats: GuardStats = { accepted: 0, rejected: 0, checkMicros: [], lastRejections: [] };
  const fileOf = (name: string) => join(opts.dataDir!, `${encodeURIComponent(name)}.ystate`);
  const log = (...a: unknown[]) => opts.log && console.log("[hiroba]", ...a);

  // Rolling back a rejected update rebuilds the shadow doc (O(board size)), so
  // repeated rejections are a DoS vector. The first one is free (honest races
  // happen); after that the user is locked out for 2s, 4s, 8s ... up to 5 min.
  // TODO(M3): also key this by client IP, since guests can mint new ids.
  const penalties = new Map<string, { count: number; until: number }>();
  const penalize = (userId: string) => {
    const p = penalties.get(userId) ?? { count: 0, until: 0 };
    p.count++;
    if (p.count >= 2) p.until = Date.now() + Math.min(300_000, 1000 * 2 ** (p.count - 1));
    penalties.set(userId, p);
  };

  const server = new Server<Ctx>({
    port: opts.port ?? 1234,
    quiet: true,
    stopOnSignals: false,
    debounce: 2000,

    async onAuthenticate({ token, connectionConfig }) {
      const actor = parseDevToken(token);
      const p = penalties.get(actor.userId);
      if (p && p.until > Date.now()) throw new Error(`cooling down after rejected updates (${Math.ceil((p.until - Date.now()) / 1000)}s)`);
      if (actor.role === "viewer") connectionConfig.readOnly = true;
      return { actor } satisfies Ctx;
    },

    async onLoadDocument({ document, documentName }) {
      if (!opts.dataDir) return;
      try {
        Y.applyUpdate(document, await readFile(fileOf(documentName)));
      } catch {
        /* new board */
      }
    },

    async afterLoadDocument({ document, documentName }) {
      const meta = getMetaMap(document);
      if (!meta.has("visibility")) {
        // server-side seed; done before the guard is created so the shadow includes it
        document.transact(() => {
          meta.set("title", documentName);
          meta.set("visibility", "link");
          meta.set("guestPolicy", DEFAULT_GUEST_POLICY);
          meta.set("initialView", { x: 0, y: 0, zoom: 1 });
        }, { source: "local" });
      }
      guards.set(documentName, new BoardGuard(document));
      log("loaded", documentName);
    },

    async beforeSync({ type, payload, document, documentName, context, connection }) {
      // 0 = SyncStep1 (a state vector, no content). 1 = SyncStep2, 2 = Update.
      if (type === 0 || connection.readOnly) return;
      const guard = guards.get(documentName);
      if (!guard) throw new Error("board not loaded");
      const r = guard.check(payload, context.actor);
      stats.checkMicros.push(r.micros);
      if (stats.checkMicros.length > 10_000) stats.checkMicros.shift();
      if (!r.ok) {
        stats.rejected++;
        stats.lastRejections.unshift({ board: documentName, user: context.actor.userId, reason: r.reason, at: Date.now() });
        stats.lastRejections.length = Math.min(stats.lastRejections.length, 50);
        log("rejected", context.actor, r.reason);
        penalize(context.actor.userId);
        reject(connection, r.reason);
      }
      stats.accepted++;
      // Apply now, synchronously, so the real doc and the shadow never diverge.
      // Hocuspocus applies the same bytes again right after; Yjs treats that as a no-op.
      Y.applyUpdate(document, payload, { source: "connection", connection });
    },

    async onStoreDocument({ document, documentName }) {
      if (!opts.dataDir) return;
      await mkdir(opts.dataDir, { recursive: true });
      await writeFile(fileOf(documentName), Y.encodeStateAsUpdate(document));
    },

    async afterUnloadDocument({ documentName }) {
      guards.get(documentName)?.shadow.destroy();
      guards.delete(documentName);
      log("unloaded", documentName);
    },

    async onRequest({ request, response }) {
      if (request.url === "/stats") {
        const sorted = [...stats.checkMicros].sort((a, b) => a - b);
        const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
        response.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        response.end(
          JSON.stringify({
            boards: guards.size,
            accepted: stats.accepted,
            rejected: stats.rejected,
            checkMicros: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: sorted.at(-1) ?? 0 },
            memoryMB: Math.round(process.memoryUsage().rss / 1e6),
            lastRejections: stats.lastRejections.slice(0, 10),
          }),
        );
        throw null; // handled: stop Hocuspocus' default response
      }
    },
  });

  return { server, guards, stats };
}

/** Tell the client why, then close. The client resets its local doc (see web/src/sync.ts). */
function reject(connection: Connection, reason: string): never {
  connection.sendStateless(JSON.stringify({ type: "rejected", reason }));
  throw Object.assign(new Error(`rejected: ${reason}`), { code: 4403, reason: "rejected" });
}
