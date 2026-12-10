/**
 * Real-time sync: Hocuspocus + BoardGuard (shadow-doc write validation).
 *
 * - Auth: session cookie on the WebSocket upgrade request. Roles come from the
 *   database (access.ts). Viewers get read-only connections.
 * - Persistence: latest Yjs state per board in board_docs.
 * - Every write is validated by BoardGuard against the board policy from the
 *   database before it reaches the document (see docs/M0-REPORT.md §4).
 */
import { Hocuspocus, isTransactionOrigin, type Connection } from "@hocuspocus/server";
import * as Y from "yjs";
import { BoardGuard, docFromState, getWidgetsMap, restoreInto, type Actor, type BoardPolicy } from "@hiroba/shared";
import { newId } from "./ids.ts";
import type { Db } from "./db.ts";
import type { Auth } from "./auth.ts";
import { boardAccess, policyOf } from "./access.ts";

export interface SyncContext {
  actor: Actor;
  /** null for anonymous viewers of link-shared boards */
  userId: string | null;
}

export interface SyncStats {
  accepted: number;
  rejected: number;
  checkMicros: number[];
  lastRejections: { board: string; user: string; reason: string; at: number }[];
}

export const CLOSE_REJECTED = 4403;
/** An automatic snapshot at most this often per board (while it is being edited). */
export const AUTO_SNAPSHOT_MS = 10 * 60_000;
/** Automatic snapshots kept per board (labelled ones are kept until deleted with the board). */
export const AUTO_SNAPSHOTS_KEPT = 50;
export const CLOSE_ACCESS_CHANGED = 4401;

export function createSync(db: Db, auth: Auth, log: (msg: string, extra?: object) => void) {
  const guards = new Map<string, BoardGuard>();
  const policies = new Map<string, BoardPolicy>();
  const stats: SyncStats = { accepted: 0, rejected: 0, checkMicros: [], lastRejections: [] };

  // Rolling back a rejected update rebuilds the shadow doc (O(board size)), so
  // repeated rejections are a DoS vector. The first is free (honest races
  // happen); then the user is locked out for 2s, 4s, 8s ... up to 5 min.
  // TODO(M3): also key by client IP once anonymous guests can edit.
  const penalties = new Map<string, { count: number; until: number }>();
  const penalize = (key: string) => {
    const p = penalties.get(key) ?? { count: 0, until: 0 };
    p.count++;
    if (p.count >= 2) p.until = Date.now() + Math.min(300_000, 1000 * 2 ** (p.count - 1));
    penalties.set(key, p);
  };

  const lastAutoSnapshot = new Map<string, number>();

  async function store(boardId: string, doc: Y.Doc) {
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    await maybeAutoSnapshot(boardId, doc, state);
    await db.query(
      `INSERT INTO board_docs (board_id, state, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [boardId, state],
    );
    await db.query("UPDATE boards SET updated_at = now() WHERE id = $1", [boardId]);
  }

  const hocuspocus = new Hocuspocus<SyncContext>({
    name: "hiroba",
    quiet: true,
    timeout: 30_000,
    debounce: 2000,
    maxDebounce: 10_000,

    async onAuthenticate({ documentName, requestHeaders, connectionConfig }) {
      const user = await auth.userFromCookieHeader(requestHeaders.get("cookie"));
      const p = user && penalties.get(user.id);
      if (p && p.until > Date.now()) throw new Error("cooling down after rejected updates");
      const access = await boardAccess(db, documentName, user?.id ?? null);
      if (!access) throw new Error("no access");
      if (access.role === "viewer") connectionConfig.readOnly = true;
      policies.set(documentName, policyOf(access.board));
      return {
        actor: { role: access.role, userId: user?.id ?? "anonymous" },
        userId: user?.id ?? null,
      } satisfies SyncContext;
    },

    async onLoadDocument({ document, documentName }) {
      const row = await db.one<{ state: Buffer }>("SELECT state FROM board_docs WHERE board_id = $1", [documentName]);
      if (row) Y.applyUpdate(document, new Uint8Array(row.state));
    },

    async afterLoadDocument({ document, documentName }) {
      guards.set(documentName, new BoardGuard(document));
      // Changes made on the server (restore, future server-side edits) do not
      // pass through beforeSync: mirror them into the shadow right away.
      document.on("update", (update: Uint8Array, origin: unknown) => {
        if (isTransactionOrigin(origin) && origin.source === "connection") return; // already in the shadow
        const g = guards.get(documentName);
        if (g) Y.applyUpdate(g.shadow, update);
      });
    },

    async beforeSync({ type, payload, document, documentName, context, connection }) {
      // 0 = SyncStep1 (a state vector, no content). 1 = SyncStep2, 2 = Update.
      if (type === 0 || connection.readOnly) return;
      const guard = guards.get(documentName);
      const policy = policies.get(documentName);
      if (!guard || !policy) throw new Error("board not loaded");
      const r = guard.check(payload, context.actor, policy);
      stats.checkMicros.push(r.micros);
      if (stats.checkMicros.length > 10_000) stats.checkMicros.shift();
      if (!r.ok) {
        stats.rejected++;
        stats.lastRejections.unshift({ board: documentName, user: context.actor.userId, reason: r.reason, at: Date.now() });
        stats.lastRejections.length = Math.min(stats.lastRejections.length, 50);
        log("update rejected", { board: documentName, user: context.actor.userId, reason: r.reason });
        penalize(context.actor.userId);
        connection.sendStateless(JSON.stringify({ type: "rejected", reason: r.reason }));
        throw Object.assign(new Error(`rejected: ${r.reason}`), { code: CLOSE_REJECTED, reason: "rejected" });
      }
      stats.accepted++;
      // Apply now, synchronously, so the real doc and the shadow never diverge.
      // Hocuspocus applies the same bytes right after; Yjs treats that as a no-op.
      Y.applyUpdate(document, payload, { source: "connection", connection });
    },

    async onStoreDocument({ document, documentName }) {
      await store(documentName, document);
    },

    async afterUnloadDocument({ documentName }) {
      guards.get(documentName)?.shadow.destroy();
      guards.delete(documentName);
      policies.delete(documentName);
    },
  });

  /** Close the matching connections on a board; their clients reconnect and are re-authorised. */
  function closeConnections(boardId: string, match: (ctx: SyncContext) => boolean = () => true) {
    const doc = hocuspocus.documents.get(boardId);
    if (!doc) return 0;
    let n = 0;
    for (const conn of doc.getConnections() as Connection<SyncContext>[]) {
      if (match(conn.context)) {
        conn.close({ code: CLOSE_ACCESS_CHANGED, reason: "access changed" });
        n++;
      }
    }
    return n;
  }

  /** Call after board settings change so the guard sees the new policy. */
  function setPolicy(boardId: string, policy: BoardPolicy) {
    if (policies.has(boardId)) policies.set(boardId, policy);
  }

  // ---- history ----

  async function maybeAutoSnapshot(boardId: string, doc: Y.Doc, state: Buffer) {
    if (!lastAutoSnapshot.has(boardId)) {
      const r = await db.one<{ t: Date | null }>("SELECT max(created_at) AS t FROM board_snapshots WHERE board_id = $1", [boardId]);
      lastAutoSnapshot.set(boardId, r?.t ? r.t.getTime() : 0);
    }
    if (Date.now() - lastAutoSnapshot.get(boardId)! < AUTO_SNAPSHOT_MS) return;
    lastAutoSnapshot.set(boardId, Date.now());
    await saveSnapshot(boardId, state, getWidgetsMap(doc).size, null, null);
    await db.query(
      `DELETE FROM board_snapshots WHERE board_id = $1 AND created_by IS NULL AND label IS NULL AND id NOT IN (
         SELECT id FROM board_snapshots WHERE board_id = $1 AND created_by IS NULL AND label IS NULL ORDER BY created_at DESC LIMIT $2)`,
      [boardId, AUTO_SNAPSHOTS_KEPT],
    );
  }

  async function saveSnapshot(boardId: string, state: Uint8Array, widgetCount: number, label: string | null, userId: string | null) {
    const id = newId();
    await db.query(
      "INSERT INTO board_snapshots (id, board_id, state, widget_count, label, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, boardId, Buffer.from(state), widgetCount, label, userId],
    );
    return id;
  }

  /** The board's current state: the live document if open, else the stored one. */
  async function currentState(boardId: string): Promise<Uint8Array> {
    const live = hocuspocus.documents.get(boardId);
    if (live) return Y.encodeStateAsUpdate(live);
    const row = await db.one<{ state: Buffer }>("SELECT state FROM board_docs WHERE board_id = $1", [boardId]);
    return row ? new Uint8Array(row.state) : Y.encodeStateAsUpdate(new Y.Doc());
  }

  async function snapshotNow(boardId: string, label: string | null, userId: string | null) {
    const state = await currentState(boardId);
    return saveSnapshot(boardId, state, getWidgetsMap(docFromState(state)).size, label, userId);
  }

  /**
   * Restore a snapshot as a forward change that reaches every open client.
   * The state before the restore is saved as a snapshot first, so a restore can be undone.
   */
  async function restore(boardId: string, snapshotId: string, userId: string) {
    const snap = await db.one<{ state: Buffer }>("SELECT state FROM board_snapshots WHERE id = $1 AND board_id = $2", [snapshotId, boardId]);
    if (!snap) return null;
    const backupId = await snapshotNow(boardId, "復元前の状態", userId);
    const source = docFromState(new Uint8Array(snap.state));
    const conn = await hocuspocus.openDirectConnection(boardId, { actor: { role: "owner", userId }, userId } satisfies SyncContext);
    let stats: ReturnType<typeof restoreInto> | null = null;
    try {
      await conn.transact((doc) => {
        stats = restoreInto(doc, source);
      });
    } finally {
      await conn.disconnect();
    }
    return { backupId, ...stats! };
  }

  /** Persist every open board now (shutdown). */
  async function storeAll() {
    await Promise.all([...hocuspocus.documents].map(([name, doc]) => store(name, doc).catch(() => {})));
  }

  /** Send a small JSON message to everyone who has the board open (chat, calendar refresh). */
  function broadcast(boardId: string, message: object) {
    hocuspocus.documents.get(boardId)?.broadcastStateless(JSON.stringify(message));
  }

  return { hocuspocus, guards, stats, closeConnections, setPolicy, storeAll, snapshotNow, restore, broadcast, currentState };
}

export type Sync = ReturnType<typeof createSync>;
