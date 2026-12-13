/**
 * A board session: Y.Doc + BoardStore + (optionally) a Hocuspocus connection.
 *
 * When the server rejects an update (BoardGuard), the local doc already
 * contains the rejected change and CRDTs cannot "unapply" it. The session
 * reports the rejection; the app then throws the doc away and opens a fresh
 * session, which syncs the authoritative server state. Unsynced local edits
 * made after the rejected one are lost (acceptable: rejections only happen
 * to clients that bypass the UI's own permission checks, or on races).
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { BASE } from "./base.ts";
import * as Y from "yjs";
import { BoardStore } from "./store.ts";

export type SyncStatus = "local" | "connecting" | "synced" | "offline" | "published";

export interface SessionOptions {
  board: string;
  userId: string;
  /** ws(s)://host/sync — the session cookie authenticates. null = local only (bench). */
  serverUrl: string | null;
  seed?: (doc: Y.Doc) => void;
  /** Read-only copy of the published version (draft mode, D11), loaded over HTTP instead of a live connection. */
  published?: () => Promise<Uint8Array>;
  onRejected(reason: string): void;
  onStatus(s: SyncStatus): void;
  /** The server closed this board for us (e.g. our access changed). */
  onClosed?(reason: string): void;
  /** The server refused to open the board (no access, or cooling down). */
  onAuthFailed?(reason: string): void;
  /** Also open the members' document (members-only replies, M11 D78). */
  members?: boolean;
}

export const syncUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${BASE}/sync`;

/** A push message from the server (chat, calendar changes). */
export interface ServerEvent {
  type: string;
  [k: string]: unknown;
}

export interface Session {
  doc: Y.Doc;
  store: BoardStore;
  provider: HocuspocusProvider | null;
  /** Subscribe to server pushes; also called with {type: "synced"} after every (re)connect. */
  onEvent(fn: (e: ServerEvent) => void): () => void;
  destroy(): void;
}

export function openSession(o: SessionOptions): Session {
  const doc = new Y.Doc();
  const listeners = new Set<(e: ServerEvent) => void>();
  const onEvent = (fn: (e: ServerEvent) => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  const emit = (e: ServerEvent) => listeners.forEach((l) => l(e));
  if (o.published) {
    o.onStatus("connecting");
    o.published().then(
      (state) => {
        Y.applyUpdate(doc, state);
        o.onStatus("published");
        emit({ type: "synced" });
      },
      (e) => o.onAuthFailed?.(e instanceof Error ? e.message : String(e)),
    );
    return { doc, store: new BoardStore(doc, o.userId), provider: null, onEvent, destroy: () => doc.destroy() };
  }
  if (!o.serverUrl) {
    o.seed?.(doc);
    o.onStatus("local");
    return { doc, store: new BoardStore(doc, o.userId), provider: null, onEvent, destroy: () => doc.destroy() };
  }
  o.onStatus("connecting");
  const provider = new HocuspocusProvider({
    url: o.serverUrl,
    name: o.board,
    document: doc,
    token: "", // auth is the HttpOnly session cookie on the WebSocket request
    onSynced: () => {
      o.onStatus("synced");
      emit({ type: "synced" }); // widgets refetch what they may have missed while offline
    },
    onDisconnect: () => o.onStatus("offline"),
    onClose: ({ event }) => {
      // a document-level close from the server keeps the socket open; report it
      // ("rejected" is handled by its own message: the session reopens itself)
      if (event.code === 1000 && event.reason && event.reason !== "rejected") o.onClosed?.(event.reason);
    },
    onAuthenticationFailed: ({ reason }) => o.onAuthFailed?.(reason),
    onStateless: ({ payload }) => {
      try {
        const m = JSON.parse(payload);
        if (m.type === "rejected") o.onRejected(String(m.reason));
        else if (typeof m.type === "string") emit(m);
      } catch {
        /* ignore */
      }
    },
  });
  const store = new BoardStore(doc, o.userId);
  // the members' document: only members may open it; it holds replies only (D78)
  let membersDoc: Y.Doc | null = null;
  let membersProvider: HocuspocusProvider | null = null;
  if (o.members) {
    membersDoc = new Y.Doc();
    const md = membersDoc;
    membersProvider = new HocuspocusProvider({
      url: o.serverUrl,
      name: `${o.board}:members`,
      document: md,
      token: "",
      onSynced: () => store.attachMembers(md),
      onAuthenticationFailed: () => store.attachMembers(null),
      onStateless: ({ payload }) => {
        try {
          const m = JSON.parse(payload);
          if (m.type === "rejected") o.onRejected(String(m.reason));
        } catch {
          /* ignore */
        }
      },
    });
  }
  return {
    doc,
    store,
    provider,
    onEvent,
    destroy() {
      membersProvider?.destroy();
      membersDoc?.destroy();
      provider.destroy();
      doc.destroy();
    },
  };
}
