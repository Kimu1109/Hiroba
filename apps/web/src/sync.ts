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
import * as Y from "yjs";
import { BoardStore } from "./store.ts";

export type SyncStatus = "local" | "connecting" | "synced" | "offline";

export interface SessionOptions {
  board: string;
  token: string;
  userId: string;
  serverUrl: string | null; // null = local only (bench / offline demo)
  seed?: (doc: Y.Doc) => void;
  onRejected(reason: string): void;
  onStatus(s: SyncStatus): void;
}

export interface Session {
  doc: Y.Doc;
  store: BoardStore;
  provider: HocuspocusProvider | null;
  destroy(): void;
}

export function openSession(o: SessionOptions): Session {
  const doc = new Y.Doc();
  if (!o.serverUrl) {
    o.seed?.(doc);
    o.onStatus("local");
    return { doc, store: new BoardStore(doc, o.userId), provider: null, destroy: () => doc.destroy() };
  }
  o.onStatus("connecting");
  const provider = new HocuspocusProvider({
    url: o.serverUrl,
    name: o.board,
    document: doc,
    token: o.token,
    onSynced: () => o.onStatus("synced"),
    onDisconnect: () => o.onStatus("offline"),
    onStateless: ({ payload }) => {
      try {
        const m = JSON.parse(payload);
        if (m.type === "rejected") o.onRejected(String(m.reason));
      } catch {
        /* ignore */
      }
    },
  });
  const store = new BoardStore(doc, o.userId);
  return {
    doc,
    store,
    provider,
    destroy() {
      provider.destroy();
      doc.destroy();
    },
  };
}
