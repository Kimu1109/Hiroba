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
import { BoardGuard, boardLinksOf, boardOfMembersDoc, cloneWidgetMap, docFromState, getWidgetsMap, membersDocName, replyFingerprint, restoreInto, widgetToJSON, type Actor, type BoardPolicy, type Change, type ReplyScope, type WidgetData } from "@hiroba/shared";
import { newId } from "./ids.ts";
import type { Guests } from "./guests.ts";
import type { Secrets } from "./secrets.ts";
import type { Db } from "./db.ts";
import type { Auth } from "./auth.ts";
import { boardAccess, policyOf, seesPublished } from "./access.ts";

export interface SyncContext {
  /** owner or invited member (not just someone the visibility lets in) */
  member: boolean;
  actor: Actor;
  /** null for anonymous viewers and guests */
  userId: string | null;
  guestId: string | null;
  /** "u:<id>" / "g:<id>" / "anon" — who to attribute changes, penalties and bans to */
  actorKey: string;
  /** shown to others (cursor labels); taken from the server, not from the client */
  displayName: string;
  ipHash: string;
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

/** Updates a connection may send per second (a drag sends one per frame). */
const UPDATE_RATE = { member: 120, guest: 40 };

export function createSync(db: Db, auth: Auth, guests: Guests, secrets: Secrets, log: (msg: string, extra?: object) => void) {
  const guards = new Map<string, BoardGuard>();
  const policies = new Map<string, BoardPolicy>();
  /** board → reply id → what the server wrote (M11, D74): a reply brought back whole must match */
  const knownReplies = new Map<string, Map<string, { fp: string; scope: ReplyScope }>>();
  async function loadKnownReplies(boardId: string) {
    if (knownReplies.has(boardId)) return;
    const rows = await db.query<{ id: string; fingerprint: string; scope: ReplyScope }>("SELECT id, fingerprint, scope FROM sticky_replies WHERE board_id = $1 AND deleted_at IS NULL", [boardId]);
    knownReplies.set(boardId, new Map(rows.map((r) => [r.id, { fp: r.fingerprint, scope: r.scope }])));
  }
  /** The replies service tells what it wrote (or removed: null). */
  function noteReply(boardId: string, replyId: string, v: { fp: string; scope: ReplyScope } | null) {
    const m = knownReplies.get(boardId);
    if (!m) return;
    if (v) m.set(replyId, v);
    else m.delete(replyId);
  }
  /** The board a document belongs to, and whether it is the members' document (D78). */
  const docInfo = (name: string) => {
    const b = boardOfMembersDoc(name);
    return b ? { boardId: b, members: true } : { boardId: name, members: false };
  };
  const stats: SyncStats = { accepted: 0, rejected: 0, checkMicros: [], lastRejections: [] };

  // Rolling back a rejected update rebuilds the shadow doc (O(board size)), so
  // repeated rejections are a DoS vector. The first is free (honest races
  // happen); then the user is locked out for 2s, 4s, 8s ... up to 5 min.
  // TODO(M3): also key by client IP once anonymous guests can edit.
  const penalties = new Map<string, { count: number; until: number }>();
  // Keyed by actor; for guests also by IP hash, so a guest cannot escape by
  // clearing cookies. Members are not locked out by IP: an office or a home
  // shares one address, and members are accountable through their account.
  const penalize = (...keys: string[]) => {
    for (const key of keys) {
      const p = penalties.get(key) ?? { count: 0, until: 0 };
      p.count++;
      if (p.count >= 2) p.until = Date.now() + Math.min(300_000, 1000 * 2 ** (p.count - 1));
      penalties.set(key, p);
    }
  };
  const coolingDown = (...keys: string[]) => keys.some((k) => (penalties.get(k)?.until ?? 0) > Date.now());

  // per-connection update budget (token bucket)
  const buckets = new WeakMap<object, { tokens: number; at: number }>();
  const takeUpdate = (conn: object, perSecond: number) => {
    const now = Date.now();
    const b = buckets.get(conn) ?? { tokens: perSecond * 2, at: now };
    b.tokens = Math.min(perSecond * 2, b.tokens + ((now - b.at) / 1000) * perSecond);
    b.at = now;
    buckets.set(conn, b);
    if (b.tokens < 1) return false;
    b.tokens--;
    return true;
  };

  // change log (who touched which widget), written in batches
  const pendingChanges = new Map<string, { board: string; ctx: SyncContext; widget: string; created: boolean }>();
  const flushChanges = async () => {
    const batch = [...pendingChanges.values()];
    pendingChanges.clear();
    for (const c of batch) {
      await db
        .query(
          `INSERT INTO board_changes (board_id, actor_key, actor_name, ip_hash, widget_id, created) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (board_id, actor_key, widget_id) DO UPDATE
             SET last_at = now(), actor_name = EXCLUDED.actor_name, ip_hash = EXCLUDED.ip_hash,
                 -- touched again after a revert: a fresh change (its baseline is newer)
                 first_at = CASE WHEN board_changes.reverted_at IS NOT NULL THEN now() ELSE board_changes.first_at END,
                 created = CASE WHEN board_changes.reverted_at IS NOT NULL THEN EXCLUDED.created ELSE board_changes.created END,
                 reverted_at = NULL`,
          [c.board, c.ctx.actorKey, c.ctx.displayName, c.ctx.ipHash, c.widget, c.created],
        )
        .catch(() => {}); // the board may have been deleted meanwhile
    }
  };
  const changeTimer = setInterval(() => void flushChanges(), 2000);
  changeTimer.unref();

  /** Is this person banned from the board (or the whole instance)? */
  async function isBanned(boardId: string, ctx: Pick<SyncContext, "userId" | "guestId" | "ipHash">) {
    const r = await db.one(
      `SELECT 1 FROM bans WHERE (board_id = $1 OR board_id IS NULL) AND (until IS NULL OR until > now())
          AND ((subject_type = 'user' AND subject = $2) OR (subject_type = 'guest' AND subject = $3)
               -- an address ban stops guests and anonymous visitors, never logged-in members sharing that address
               OR (subject_type = 'ip' AND subject = $4 AND $2 = ''))
        LIMIT 1`,
      [boardId, ctx.userId ?? "", ctx.guestId ?? "", ctx.ipHash],
    );
    return !!r;
  }

  // ---- M9: rows kept outside the document for widgets that may be gone ----
  /** boards where a widget was deleted since the last store: their reactions and votes are swept then */
  // widgets deleted, per board, with when (D73): their reactions, votes and dots stay for 10 minutes,
  // so undo or a restore within that time brings everything back
  const deletedAt = new Map<string, Map<string, number>>();
  /** Delete the rows of widgets that have stayed deleted for `graceMs`. */
  async function sweepDeleted(graceMs = 10 * 60_000) {
    const now = Date.now();
    for (const [boardId, widgets] of deletedAt) {
      const due = [...widgets].filter(([, t]) => now - t >= graceMs).map(([id]) => id);
      if (!due.length) continue;
      const doc = hocuspocus.documents.get(boardId) ?? docFromState(await currentState(boardId));
      const live = getWidgetsMap(doc);
      const gone = due.filter((id) => !live.has(id));
      for (const id of due) widgets.delete(id);
      if (!widgets.size) deletedAt.delete(boardId);
      if (!gone.length) continue;
      await db.query("DELETE FROM reactions WHERE board_id = $1 AND widget_id = ANY($2)", [boardId, gone]);
      // replies attached to what is gone go too (D74); detached ones stay
      await sweepReplies(boardId, new Set(gone)).catch(() => {});
      await db.query("DELETE FROM poll_votes WHERE board_id = $1 AND widget_id = ANY($2)", [boardId, gone]);
      await db.query("DELETE FROM dot_votes v USING dot_vote_sessions s WHERE v.session_id = s.id AND s.board_id = $1 AND v.widget_id = ANY($2)", [boardId, gone]);
    }
  }

  /** Remove the attached replies (both documents) of widgets that are gone for good, and their rows. */
  async function sweepReplies(boardId: string, gone: Set<string>) {
    const main = hocuspocus.documents.get(boardId) ?? docFromState(await currentState(boardId));
    const all = new Map<string, WidgetData>();
    const scopeOf = new Map<string, ReplyScope>();
    const read = (doc: Y.Doc, scope: ReplyScope) =>
      getWidgetsMap(doc).forEach((m, id) => {
        if (m instanceof Y.Map) {
          all.set(id, widgetToJSON(id, m));
          scopeOf.set(id, scope);
        }
      });
    read(main, "board");
    read(await membersDoc(boardId), "members");
    const doomed = { board: [] as string[], members: [] as string[] };
    for (const w of all.values()) {
      if (w.type !== "reply" || !w.reply?.attached) continue;
      // only replies hanging (through attached replies) on a widget that is gone
      let cur: WidgetData | undefined = w;
      while (cur?.type === "reply" && cur.reply?.attached && cur.reply.to && all.has(cur.reply.to)) cur = all.get(cur.reply.to);
      const anchor = cur?.type === "reply" && cur.reply?.attached ? cur.reply.to : undefined;
      if (anchor && gone.has(anchor) && !all.has(anchor)) doomed[scopeOf.get(w.id)!].push(w.id);
    }
    for (const scope of ["board", "members"] as const) {
      if (!doomed[scope].length) continue;
      await transactOn(boardId, scope, (doc) => doomed[scope].forEach((id) => getWidgetsMap(doc).delete(id)));
    }
    const ids = [...doomed.board, ...doomed.members];
    if (ids.length) await db.query("UPDATE sticky_replies SET deleted_at = now() WHERE board_id = $1 AND id = ANY($2) AND deleted_at IS NULL", [boardId, ids]);
    ids.forEach((id) => noteReply(boardId, id, null));
    await db.query("DELETE FROM widget_watches WHERE board_id = $1 AND widget_id = ANY($2)", [boardId, [...gone]]);
  }

  /** "Assigned" notifications (D63): someone else put a member in charge of a checklist item. */
  async function notifyAssignees(boardId: string, ctx: SyncContext, changes: Change[]) {
    for (const c of changes) {
      if (c.kind !== "widget" || c.after?.type !== "todo") continue;
      for (const [itemId, item] of Object.entries(c.after.items ?? {})) {
        const was = c.before?.items?.[itemId]?.assignee;
        if (!item.assignee || item.assignee === was || item.assignee === ctx.userId) continue;
        const a = await boardAccess(db, boardId, item.assignee);
        const u = a && (await db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [item.assignee]));
        if (!u || u.disabled_at) continue;
        await db.query(
          "INSERT INTO notifications (id, user_id, kind, board_id, thread_id, comment_id, actor_name, excerpt) VALUES ($1, $2, 'assigned', $3, $4, $5, $6, $7)",
          [newId(), item.assignee, boardId, c.id, itemId, ctx.displayName, (item.text || String(c.after.props.title ?? "")).replace(/\s+/g, " ").slice(0, 140)],
        );
      }
    }
  }

  const lastAutoSnapshot = new Map<string, number>();
  // "board|actor" -> when a baseline was saved for that writer (see beforeSync)
  const baselines = new Map<string, number>();

  async function store(docName: string, doc: Y.Doc) {
    const state = Buffer.from(Y.encodeStateAsUpdate(doc));
    const { boardId, members } = docInfo(docName);
    if (members) {
      await db.query(
        `INSERT INTO board_member_docs (board_id, state, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
        [boardId, state],
      ).catch(() => {}); // the board may have been deleted meanwhile
      return;
    }
    await maybeAutoSnapshot(boardId, doc, state);
    await db.query(
      `INSERT INTO board_docs (board_id, state, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [boardId, state],
    );
    await db.query("UPDATE boards SET updated_at = now() WHERE id = $1", [boardId]);
    await indexLinks(boardId, doc);
  }

  // ---- links between boards (M7, D53) ----
  const knownLinks = new Map<string, string>(); // board -> its link list as last written

  /** Record which boards this board's buttons open (only when that changed). */
  async function indexLinks(boardId: string, doc: Y.Doc) {
    const links = boardLinksOf(doc, boardId).sort();
    const key = links.join(",");
    if (knownLinks.get(boardId) === key) return;
    await db.tx(async (q) => {
      await q.query("DELETE FROM board_links WHERE from_board_id = $1", [boardId]);
      if (links.length) await q.query("INSERT INTO board_links (from_board_id, to_board_id) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING", [boardId, links]);
      await q.query("UPDATE boards SET links_indexed = true WHERE id = $1", [boardId]);
    });
    knownLinks.set(boardId, key);
  }

  /** Read the links of boards that were never indexed (from before M7, imports, templates). */
  async function indexPendingLinks(limit = 200) {
    const rows = await db.query<{ board_id: string; state: Buffer }>(
      "SELECT d.board_id, d.state FROM board_docs d JOIN boards b ON b.id = d.board_id WHERE NOT b.links_indexed AND b.deleted_at IS NULL LIMIT $1",
      [limit],
    );
    for (const r of rows) {
      const live = hocuspocus.documents.get(r.board_id);
      await indexLinks(r.board_id, live ?? docFromState(r.state)).catch(() => {});
    }
    return rows.length;
  }

  const hocuspocus = new Hocuspocus<SyncContext>({
    name: "hiroba",
    quiet: true,
    timeout: 30_000,
    debounce: 2000,
    maxDebounce: 10_000,

    async onAuthenticate({ documentName: docName, requestHeaders, connectionConfig }) {
      const { boardId: documentName, members } = docInfo(docName);
      const cookie = requestHeaders.get("cookie");
      const user = await auth.userFromCookieHeader(cookie);
      const guest = user ? null : await guests.fromCookieHeader(cookie);
      const ipHash = secrets.ipHash(requestHeaders.get("x-hiroba-ip") ?? "unknown");
      const actorKey = user ? `u:${user.id}` : guest ? `g:${guest.id}` : "anon";
      if (coolingDown(actorKey, ...(user ? [] : [`ip:${ipHash}`]))) throw new Error("cooling down after rejected updates");
      const access = await boardAccess(db, documentName, user?.id ?? null);
      if (!access) throw new Error("no access");
      // draft mode: visitors get the published version over HTTP, never the live document
      if (seesPublished(access)) throw new Error("draft");
      // the members' document (D78): members only (participants and viewers included), never visitors or guests
      if (members && !access.member) throw new Error("members only");
      const ctx: SyncContext = {
        member: access.member,
        actor: { role: access.role, userId: user?.id ?? guest?.id ?? "anonymous" },
        userId: user?.id ?? null,
        guestId: guest?.id ?? null,
        actorKey,
        displayName: user?.displayName ?? guest?.displayName ?? "閲覧者",
        ipHash,
      };
      if (access.role !== "owner" && (await isBanned(documentName, ctx))) throw new Error("banned");
      const policy = policyOf(access.board);
      // guests write only when the owner allows it, and only with an identity (login or guest cookie)
      const guestCanWrite = access.role === "guest" && policy.guestPolicy.canEdit && actorKey !== "anon";
      if (access.role === "viewer" || access.role === "participant" || (access.role === "guest" && !guestCanWrite)) connectionConfig.readOnly = true;
      if (members && access.role !== "owner" && access.role !== "editor") connectionConfig.readOnly = true;
      policies.set(docName, policy);
      if (guest) void guests.touch(guest.id, ipHash);
      return ctx;
    },

    // Cursor labels come from the server: nobody can show up as someone else.
    async beforeHandleAwareness({ states, context }) {
      if (!context) return;
      for (const st of states.values()) {
        if (st.user && typeof st.user === "object") st.user = { ...st.user, name: context.displayName };
      }
    },

    async onLoadDocument({ document, documentName }) {
      const { boardId, members } = docInfo(documentName);
      const row = await db.one<{ state: Buffer }>(`SELECT state FROM ${members ? "board_member_docs" : "board_docs"} WHERE board_id = $1`, [boardId]);
      if (row) Y.applyUpdate(document, new Uint8Array(row.state));
    },

    async afterLoadDocument({ document, documentName }) {
      guards.set(documentName, new BoardGuard(document));
      await loadKnownReplies(docInfo(documentName).boardId).catch(() => {});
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
      const isGuest = context.actor.role === "guest";
      if (!takeUpdate(connection, isGuest ? UPDATE_RATE.guest : UPDATE_RATE.member)) {
        stats.rejected++;
        penalize(context.actorKey, ...(context.userId ? [] : [`ip:${context.ipHash}`]));
        connection.sendStateless(JSON.stringify({ type: "rejected", reason: "too many updates" }));
        throw Object.assign(new Error("rejected: too many updates"), { code: CLOSE_REJECTED, reason: "rejected" });
      }
      const guard = guards.get(documentName);
      const policy = policies.get(documentName);
      if (!guard || !policy) throw new Error("board not loaded");
      const { boardId, members } = docInfo(documentName);
      const scope: ReplyScope = members ? "members" : "board";
      const known = knownReplies.get(boardId);
      const r = guard.check(payload, context.actor, policy, {
        onlyReplies: members,
        replyKnown: (w) => {
          const k = known?.get(w.id);
          return !!k && k.scope === scope && k.fp === replyFingerprint(w);
        },
      });
      stats.checkMicros.push(r.micros);
      if (stats.checkMicros.length > 10_000) stats.checkMicros.shift();
      if (!r.ok) {
        stats.rejected++;
        stats.lastRejections.unshift({ board: documentName, user: context.actor.userId, reason: r.reason, at: Date.now() });
        stats.lastRejections.length = Math.min(stats.lastRejections.length, 50);
        log("update rejected", { board: documentName, user: context.actor.userId, reason: r.reason });
        penalize(context.actorKey, ...(context.userId ? [] : [`ip:${context.ipHash}`]));
        connection.sendStateless(JSON.stringify({ type: "rejected", reason: r.reason }));
        throw Object.assign(new Error(`rejected: ${r.reason}`), { code: CLOSE_REJECTED, reason: "rejected" });
      }
      stats.accepted++;
      // Before someone's first change (per 10 min), keep the state as it was:
      // "revert everything X did" restores their widgets from it.
      const bKey = `${documentName}|${context.actorKey}`;
      if (!members && r.changes.some((c) => c.kind === "widget") && Date.now() - (baselines.get(bKey) ?? 0) > AUTO_SNAPSHOT_MS) {
        baselines.set(bKey, Date.now());
        const pre = Y.encodeStateAsUpdate(document);
        // stamped with the capture time: the insert may run later, after the change is logged
        // labelled with whose first change it precedes: reverts use that writer's own baseline
        void saveSnapshot(documentName, pre, getWidgetsMap(document).size, context.actorKey, null, "baseline", new Date()).catch(() => {});
      }
      for (const c of r.changes) {
        if (c.kind !== "widget" || !c.before || c.after) continue;
        if (members) continue;
        const m = deletedAt.get(documentName) ?? deletedAt.set(documentName, new Map()).get(documentName)!;
        m.set(c.id, Date.now());
      }
      if (!members && r.changes.some((c) => c.kind === "widget" && c.after?.type === "todo")) void notifyAssignees(documentName, context, r.changes).catch(() => {});
      for (const c of r.changes) {
        if (c.kind !== "widget" || members) continue;
        const key = `${documentName}|${context.actorKey}|${c.id}`;
        if (!pendingChanges.has(key)) pendingChanges.set(key, { board: documentName, ctx: context, widget: c.id, created: !c.before });
      }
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
      const b = docInfo(documentName).boardId;
      if (!hocuspocus.documents.has(b) && !hocuspocus.documents.has(membersDocName(b))) knownReplies.delete(b);
    },
  });

  /** Close the matching connections on a board; their clients reconnect and are re-authorised. */
  function closeConnections(boardId: string, match: (ctx: SyncContext) => boolean = () => true) {
    let n = 0;
    for (const name of [boardId, membersDocName(boardId)]) {
      const doc = hocuspocus.documents.get(name);
      if (!doc) continue;
      for (const conn of doc.getConnections() as Connection<SyncContext>[]) {
        if (match(conn.context)) {
          conn.close({ code: CLOSE_ACCESS_CHANGED, reason: "access changed" });
          n++;
        }
      }
    }
    return n;
  }

  /** Disconnect a user from every open board (account disabled, logged out everywhere). */
  function closeUserEverywhere(userId: string) {
    for (const name of hocuspocus.documents.keys()) if (!boardOfMembersDoc(name)) closeConnections(name, (ctx) => ctx.userId === userId);
  }

  /** Call after board settings change so the guard sees the new policy. */
  function setPolicy(boardId: string, policy: BoardPolicy) {
    if (policies.has(boardId)) policies.set(boardId, policy);
    if (policies.has(membersDocName(boardId))) policies.set(membersDocName(boardId), policy);
  }

  // ---- history ----

  async function maybeAutoSnapshot(boardId: string, doc: Y.Doc, state: Buffer) {
    if (!lastAutoSnapshot.has(boardId)) {
      const r = await db.one<{ t: Date | null }>("SELECT max(created_at) AS t FROM board_snapshots WHERE board_id = $1 AND kind = 'auto'", [boardId]);
      lastAutoSnapshot.set(boardId, r?.t ? r.t.getTime() : 0);
    }
    if (Date.now() - lastAutoSnapshot.get(boardId)! < AUTO_SNAPSHOT_MS) return;
    lastAutoSnapshot.set(boardId, Date.now());
    await saveSnapshot(boardId, state, getWidgetsMap(doc).size, null, null, "auto");
    await db.query(
      `DELETE FROM board_snapshots WHERE board_id = $1 AND kind = 'auto' AND id NOT IN (
         SELECT id FROM board_snapshots WHERE board_id = $1 AND kind = 'auto' ORDER BY created_at DESC LIMIT $2)`,
      [boardId, AUTO_SNAPSHOTS_KEPT],
    );
    // baselines only matter for a while (reverting recent vandalism)
    await db.query("DELETE FROM board_snapshots WHERE board_id = $1 AND kind = 'baseline' AND created_at < now() - interval '14 days'", [boardId]);
  }

  type SnapshotKind = "auto" | "manual" | "baseline" | "backup";
  async function saveSnapshot(
    boardId: string,
    state: Uint8Array,
    widgetCount: number,
    label: string | null,
    userId: string | null,
    kind: SnapshotKind,
    at: Date = new Date(),
  ) {
    const id = newId();
    await db.query(
      "INSERT INTO board_snapshots (id, board_id, state, widget_count, label, created_by, kind, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [id, boardId, Buffer.from(state), widgetCount, label, userId, kind, at],
    );
    return id;
  }

  /** The board's current state: the live document if open, else the stored one. */
  /** One widget as it is now (open board, else the stored state). */
  async function readWidget(boardId: string, widgetId: string, opts: { members?: boolean } = {}): Promise<WidgetData | undefined> {
    const doc = hocuspocus.documents.get(boardId) ?? docFromState(await currentState(boardId));
    const m = getWidgetsMap(doc).get(widgetId);
    if (m instanceof Y.Map) return widgetToJSON(widgetId, m);
    // members-only replies (D78) take reactions and votes too
    if (opts.members === false) return undefined;
    const md = getWidgetsMap(await membersDoc(boardId)).get(widgetId);
    return md instanceof Y.Map ? widgetToJSON(widgetId, md) : undefined;
  }

  /** The members' document (D78) as it is now. */
  async function membersDoc(boardId: string): Promise<Y.Doc> {
    const live = hocuspocus.documents.get(membersDocName(boardId));
    if (live) return live;
    const row = await db.one<{ state: Buffer }>("SELECT state FROM board_member_docs WHERE board_id = $1", [boardId]);
    return docFromState(row ? new Uint8Array(row.state) : Y.encodeStateAsUpdate(new Y.Doc()));
  }

  /** Change a board document on the server (replies, D74): one transaction, sent to everyone like any change. */
  async function transactOn(boardId: string, scope: ReplyScope, fn: (doc: Y.Doc) => void) {
    const conn = await hocuspocus.openDirectConnection(scope === "members" ? membersDocName(boardId) : boardId, {
      member: true, actor: { role: "owner", userId: "server" }, userId: null, guestId: null, actorKey: "server", displayName: "", ipHash: "",
    } satisfies SyncContext);
    try {
      await conn.transact(fn);
    } finally {
      await conn.disconnect();
    }
  }

  /** A board meta value as it is now. */
  async function readMeta(boardId: string, key: string): Promise<unknown> {
    const doc = hocuspocus.documents.get(boardId) ?? docFromState(await currentState(boardId));
    return doc.getMap("meta").get(key);
  }

  async function currentState(boardId: string): Promise<Uint8Array> {
    const live = hocuspocus.documents.get(boardId);
    if (live) return Y.encodeStateAsUpdate(live);
    const row = await db.one<{ state: Buffer }>("SELECT state FROM board_docs WHERE board_id = $1", [boardId]);
    return row ? new Uint8Array(row.state) : Y.encodeStateAsUpdate(new Y.Doc());
  }

  async function snapshotNow(boardId: string, label: string | null, userId: string | null, kind: SnapshotKind = "manual") {
    const state = await currentState(boardId);
    return saveSnapshot(boardId, state, getWidgetsMap(docFromState(state)).size, label, userId, kind);
  }

  /**
   * Restore a snapshot as a forward change that reaches every open client.
   * The state before the restore is saved as a snapshot first, so a restore can be undone.
   */
  async function restore(boardId: string, snapshotId: string, userId: string) {
    const snap = await db.one<{ state: Buffer }>("SELECT state FROM board_snapshots WHERE id = $1 AND board_id = $2", [snapshotId, boardId]);
    if (!snap) return null;
    const backupId = await snapshotNow(boardId, "復元前の状態", userId, "backup");
    const source = docFromState(new Uint8Array(snap.state));
    const conn = await hocuspocus.openDirectConnection(boardId, { member: true, actor: { role: "owner", userId }, userId, guestId: null, actorKey: `u:${userId}`, displayName: "", ipHash: "" } satisfies SyncContext);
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

  /**
   * Undo everything one person (user or guest) did on a board, optionally
   * only since a time: widgets they created are removed, widgets they changed
   * or deleted come back as they were just before their first change (from
   * the baseline snapshot). Applied as one forward change, like a restore.
   */
  async function revertActor(boardId: string, actorKey: string, byUserId: string, since?: Date) {
    await flushChanges();
    const rows = await db.query<{ widget_id: string; first_at: Date }>(
      "SELECT widget_id, first_at FROM board_changes WHERE board_id = $1 AND actor_key = $2 AND last_at >= $3 AND reverted_at IS NULL",
      [boardId, actorKey, since ?? new Date(0)],
    );
    if (!rows.length) return { restored: 0, removed: 0, backupId: null };
    // The state just before this writer's first (not yet reverted) change: their own earliest
    // baseline since their last revert. Change records are written in batches, so "the latest
    // snapshot before first_at" could be someone else's baseline that already holds their edits.
    let base: { state: Buffer } | undefined;
    if (!since) {
      const lastRevert = await db.one<{ t: Date | null }>("SELECT max(reverted_at) AS t FROM board_changes WHERE board_id = $1 AND actor_key = $2", [boardId, actorKey]);
      base = await db.one<{ state: Buffer }>(
        `SELECT state FROM board_snapshots WHERE board_id = $1 AND kind = 'baseline' AND label = $2 AND created_at >= $3
          ORDER BY created_at ASC LIMIT 1`,
        [boardId, actorKey, lastRevert?.t ?? new Date(0)],
      );
    }
    if (!base) {
      const from = since ?? new Date(Math.min(...rows.map((r) => r.first_at.getTime())));
      base = await db.one<{ state: Buffer }>("SELECT state FROM board_snapshots WHERE board_id = $1 AND created_at <= $2 ORDER BY created_at DESC LIMIT 1", [boardId, from]);
    }
    const baseDoc = base ? docFromState(new Uint8Array(base.state)) : docFromState(Y.encodeStateAsUpdate(new Y.Doc()));
    const backupId = await snapshotNow(boardId, "一括取り消しの前", byUserId, "backup");
    const counts = { restored: 0, removed: 0 };
    const conn = await hocuspocus.openDirectConnection(boardId, { member: true, actor: { role: "owner", userId: byUserId }, userId: byUserId, guestId: null, actorKey: `u:${byUserId}`, displayName: "", ipHash: "" } satisfies SyncContext);
    try {
      await conn.transact((doc) => {
        const tw = getWidgetsMap(doc);
        const bw = getWidgetsMap(baseDoc);
        for (const { widget_id: id } of rows) {
          const was = bw.get(id);
          if (was) {
            tw.set(id, cloneWidgetMap(was));
            counts.restored++;
          } else if (tw.has(id)) {
            tw.delete(id);
            counts.removed++;
          }
        }
      });
    } finally {
      await conn.disconnect();
    }
    await db.query("UPDATE board_changes SET reverted_at = now() WHERE board_id = $1 AND actor_key = $2 AND reverted_at IS NULL", [boardId, actorKey]);
    baselines.delete(`${boardId}|${actorKey}`); // their next change starts from a fresh baseline
    return { ...counts, backupId };
  }

  /** Persist every open board now (shutdown). */
  async function storeAll() {
    clearInterval(changeTimer);
    await flushChanges();
    await Promise.all([...hocuspocus.documents].map(([name, doc]) => store(name, doc).catch(() => {})));
  }

  /** Send a small JSON message to everyone who has the board open (chat, calendar refresh). */
  function broadcast(boardId: string, message: object) {
    hocuspocus.documents.get(boardId)?.broadcastStateless(JSON.stringify(message));
  }

  return { hocuspocus, guards, stats, noteReply, membersDoc, transactOn, sweepReplies, sweepDeleted, indexPendingLinks, closeConnections, setPolicy, storeAll, snapshotNow, restore, broadcast, currentState, readWidget, readMeta, flushChanges, isBanned, revertActor, closeUserEverywhere };
}

export type Sync = ReturnType<typeof createSync>;
