/**
 * Replies with sticky notes (M11, D74〜D79): the "返信 N" badges and the
 * buttons over the board, the place where a reply is written, and the side
 * list of threads. The replies themselves are widgets (type "reply") drawn
 * by the canvas; the server writes them (POST /replies) so that nobody can
 * write a reply in someone else's name.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { firstUrl, PALETTE, REPLY_LIMITS, REPLY_LAYOUT, REPLYABLE_TYPES, replyProps, widgetExcerpt, type WidgetData } from "@hiroba/shared";
import {
  IconArrowBackUp,
  IconBell,
  IconBellOff,
  IconChevronDown,
  IconChevronUp,
  IconCircleCheck,
  IconEdit,
  IconLock,
  IconMessageCirclePlus,
  IconMessageDots,
  IconNote,
  IconPalette,
  IconPhoto,
  IconTrash,
  IconUnlink,
  IconX,
} from "@tabler/icons-react";
import { embedApi, errorMessage, repliesApi, type LinkPreview, type Member, type ReplyScope } from "../api.ts";
import type { Camera } from "../camera.ts";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";
import { MentionText, replyAuthorName, replyDate, useMembers } from "../reply-view.tsx";

/** What this person may do with replies on the open board. */
export interface ReplyAbilities {
  boardId: string;
  /** may write replies (D79) */
  canReply: boolean;
  /** may add images */
  canAttach: boolean;
  /** owner or editor: may delete, detach and recolour any reply */
  isEditor: boolean;
  /** owner or invited member: may write members-only threads (D78) */
  isMember: boolean;
  isAdmin: boolean;
  loggedIn: boolean;
  /** user id, or guest id */
  me: string | null;
  /** the board can be seen by people who are not members (a reply shown on the board is public) */
  publicBoard: boolean;
  assetsUrl: string;
}

/** Writing a reply: to a widget or reply, a note placed at a point, or a change to one's own reply. */
export type Compose = { kind: "new"; to?: string; x?: number; y?: number } | { kind: "edit"; id: string };

const isMine = (w: WidgetData, me: string | null) => {
  const a = replyProps(w).author;
  return !!me && !!a && a.kind !== "imported" && a.id === me;
};
export const canReplyTo = (w: WidgetData | undefined) => !!w && REPLYABLE_TYPES.includes(w.type) && !(w.type === "reply" && replyProps(w).deleted);

/** The widget at the top of the column a reply hangs in (itself for a widget or a free reply). */
export function anchorOf(store: BoardStore, id: string): string {
  let cur = store.raw.get(id);
  for (let i = 0; i < 50 && cur?.type === "reply" && cur.reply?.attached && cur.reply.to; i++) {
    const up = store.raw.get(cur.reply.to);
    if (!up) break;
    cur = up;
  }
  return cur?.id ?? id;
}

function useCameraTick(camera: Camera) {
  return useSyncExternalStore(
    useCallback((cb) => camera.onChange(cb), [camera]),
    () => `${camera.x},${camera.y},${camera.zoom},${camera.viewW},${camera.viewH}`,
  );
}

function useStoreVersion(store: BoardStore) {
  return useSyncExternalStore(
    useCallback((cb) => store.subscribe(cb), [store]),
    () => store.version,
  );
}

// ---- read marks and watching (D77) ----

export function useReplies(o: { boardId: string; store: BoardStore; online: boolean; loggedIn: boolean; me: string | null; onEvent(fn: (e: { type: string }) => void): () => void }) {
  const { boardId, store, online, loggedIn, me } = o;
  const [readAt, setReadAt] = useState<number | null>(null);
  const [watches, setWatches] = useState<Record<string, "watch" | "mute">>({});
  const version = useStoreVersion(store);
  useEffect(() => {
    if (!online || !loggedIn) return;
    let on = true;
    repliesApi.me(boardId).then(
      (r) => {
        if (!on) return;
        setReadAt(r.readAt ? new Date(r.readAt).getTime() : 0);
        setWatches(r.watches);
      },
      () => {},
    );
    // opening the board reads its replies (the dots stay for this visit)
    const t = setTimeout(() => void repliesApi.read(boardId).catch(() => {}), 4000);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [boardId, online, loggedIn]);
  const unread = useMemo(() => {
    if (readAt === null) return 0;
    let n = 0;
    for (const id of store.replyIds) {
      const w = store.raw.get(id);
      if (!w || w.createdAt <= readAt) continue;
      const p = replyProps(w);
      if (!p.deleted && p.author?.id !== me) n++;
    }
    return n;
  }, [readAt, store, me, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const markRead = useCallback(() => {
    if (readAt === null || !unread) return;
    setReadAt(Date.now());
    void repliesApi.read(boardId).catch(() => {});
  }, [boardId, readAt, unread]);
  const setWatch = useCallback(
    async (widgetId: string, mode: "watch" | "mute" | null) => {
      await repliesApi.watch(boardId, widgetId, mode);
      setWatches((w) => {
        const next = { ...w };
        if (mode) next[widgetId] = mode;
        else delete next[widgetId];
        return next;
      });
    },
    [boardId],
  );
  // a reply on this board may be a notification for us: let the bell look again
  useEffect(() => o.onEvent((e) => e.type === "synced" && window.dispatchEvent(new Event("hiroba:replies"))), [o.onEvent]); // eslint-disable-line react-hooks/exhaustive-deps
  return { readAt, unread, markRead, watches, setWatch };
}

/** Per-person folding of columns, kept on the device (D74). */
export function useReplyFolds(store: BoardStore, boardId: string) {
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`hiroba:reply-folds:${boardId}`);
      if (raw) store.setFolds(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }, [store, boardId]);
  return useCallback(
    (anchor: string, f: "open" | "closed" | "auto") => {
      store.setFold(anchor, f);
      try {
        localStorage.setItem(`hiroba:reply-folds:${boardId}`, JSON.stringify(store.foldState));
      } catch {
        /* full or blocked */
      }
    },
    [store, boardId],
  );
}

// ---- over the board ----

export function RepliesLayer({
  store,
  camera,
  ab,
  focus,
  compose,
  setCompose,
  placing,
  setPlacing,
  setFold,
  watches,
  setWatch,
  readAt,
  onToast,
  hidden,
}: {
  store: BoardStore;
  camera: Camera;
  ab: ReplyAbilities;
  /** the widget selected alone, or under the pointer */
  focus: string | null;
  compose: Compose | null;
  setCompose(c: Compose | null): void;
  placing: boolean;
  setPlacing(b: boolean): void;
  setFold(anchor: string, f: "open" | "closed" | "auto"): void;
  watches: Record<string, "watch" | "mute">;
  setWatch(widgetId: string, mode: "watch" | "mute" | null): Promise<void>;
  readAt: number | null;
  onToast(text: string, error?: boolean): void;
  /** nothing over the board (presenting, phone layout) */
  hidden?: boolean;
}) {
  useCameraTick(camera);
  useStoreVersion(store);
  const [menu, setMenu] = useState<string | null>(null);
  const [colorFor, setColorFor] = useState<string | null>(null);
  if (hidden) return null;
  const z = camera.zoom;
  const sx = (x: number) => (x - camera.x) * z;
  const sy = (y: number) => (y - camera.y) * z;
  const view = { x: camera.x, y: camera.y, w: camera.viewW / z, h: camera.viewH / z };
  const inView = (w: { x: number; y: number; w: number; h: number }) => w.x < view.x + view.w && w.x + w.w > view.x && w.y < view.y + view.h && w.y + w.h > view.y;

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) onToast(ok);
    } catch (e) {
      onToast(errorMessage(e), true);
    }
  };

  // badges of the columns on screen
  const badges: React.ReactNode[] = [];
  for (const col of store.layout.columns.values()) {
    const a = store.widgets.get(col.anchor);
    if (!a || !inView({ x: a.x, y: a.y, w: a.w + REPLY_LAYOUT.gap + REPLY_LAYOUT.width, h: Math.max(a.h, col.bottom - a.y) })) continue;
    const fold = store.foldOf(col.anchor);
    const allShown = col.hidden === 0 && col.resolved === 0 && fold !== "closed";
    const fresh =
      readAt !== null &&
      [...store.replyIds].some((id) => {
        const r = store.raw.get(id);
        return !!r && r.createdAt > readAt && anchorOf(store, id) === col.anchor && replyProps(r).author?.id !== ab.me && !col.shown.includes(id);
      });
    badges.push(
      <div key={`b-${col.anchor}`} className="reply-badge" style={{ left: sx(a.x + a.w) - 4, top: sy(a.y) - 14 }}>
        <button
          className={fresh ? "fresh" : ""}
          onClick={() => setFold(col.anchor, allShown ? "closed" : "open")}
          title={allShown ? "返信をたたむ" : "返信を広げる"}
          aria-label={`返信 ${col.count} 件 (${allShown ? "たたむ" : "広げる"})`}
        >
          返信 {col.count}
          <Ico icon={allShown ? IconChevronUp : IconChevronDown} size={12} />
        </button>
        {ab.loggedIn && (
          <button className="reply-badge-more" aria-label="この部品の返信の通知" onClick={() => setMenu(menu === col.anchor ? null : col.anchor)}>
            <Ico icon={watches[col.anchor] === "mute" ? IconBellOff : IconBell} size={12} />
          </button>
        )}
        {menu === col.anchor && (
          <div className="reply-menu" role="menu" onMouseLeave={() => setMenu(null)}>
            {watches[col.anchor] !== "watch" && (
              <button role="menuitem" onClick={() => (setMenu(null), void act(() => setWatch(col.anchor, "watch"), "この部品の返信を見守ります"))}>
                <Ico icon={IconBell} size={14} /> この部品の返信を見守る
              </button>
            )}
            {watches[col.anchor] !== "mute" && (
              <button role="menuitem" onClick={() => (setMenu(null), void act(() => setWatch(col.anchor, "mute"), "この部品の返信の通知を止めました (メンションは届きます)"))}>
                <Ico icon={IconBellOff} size={14} /> この部品の返信の通知を止める
              </button>
            )}
            {watches[col.anchor] && (
              <button role="menuitem" onClick={() => (setMenu(null), void act(() => setWatch(col.anchor, null)))}>
                いつもの通知に戻す
              </button>
            )}
          </div>
        )}
      </div>,
    );
    if (col.hidden > 0 || col.resolved > 0) {
      badges.push(
        <button key={`m-${col.anchor}`} className="reply-more" style={{ left: sx(col.x), top: sy(col.bottom) }} onClick={() => setFold(col.anchor, "open")}>
          {col.hidden > 0 ? `ほか ${col.hidden} 件` : ""}
          {col.hidden > 0 && col.resolved > 0 ? " · " : ""}
          {col.resolved > 0 ? `解決済み ${col.resolved} 件` : ""}
        </button>,
      );
    }
  }

  // dotted lines from replies moved out of their column to what they answer (D74)
  const lines: React.ReactNode[] = [];
  for (const id of store.replyIds) {
    const r = store.widgets.get(id);
    const to = r?.reply?.to;
    if (!r || r.reply?.attached || !to) continue;
    const t = store.widgets.get(to);
    if (!t || (!inView(r) && !inView(t))) continue;
    lines.push(<line key={id} x1={sx(r.x + r.w / 2)} y1={sy(r.y + r.h / 2)} x2={sx(t.x + t.w / 2)} y2={sy(t.y + t.h / 2)} />);
  }

  // buttons for the focused widget
  const fw = focus ? store.widgets.get(focus) : undefined;
  let tools: React.ReactNode = null;
  if (fw && !compose && !placing && canReplyTo(fw) && fw.type !== "connector") {
    const isReply = fw.type === "reply";
    const raw = store.raw.get(fw.id) ?? fw;
    const mine = isReply && isMine(fw, ab.me);
    const root = isReply ? fw.reply?.root : undefined;
    const rootW = root ? store.raw.get(root) : undefined;
    const isRoot = isReply && root === fw.id;
    const wroteHere = isReply && [...store.replyIds].some((id) => store.raw.get(id)?.reply?.root === root && isMine(store.raw.get(id)!, ab.me));
    const canMove = isReply && (ab.isEditor || mine);
    const left = sx(fw.x + fw.w) + 6;
    const top = sy(fw.y) + (store.layout.columns.has(fw.id) ? 14 : 0);
    tools = (
      <div className="reply-tools" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
        {ab.canReply && (
          <button className="primary" onClick={() => setCompose({ kind: "new", to: fw.id })} title="返信 (R)">
            <Ico icon={IconMessageCirclePlus} size={14} /> {isReply ? "返信する" : "返信"}
          </button>
        )}
        {isReply && mine && (
          <button onClick={() => setCompose({ kind: "edit", id: fw.id })} aria-label="直す" title="直す">
            <Ico icon={IconEdit} size={14} />
          </button>
        )}
        {isReply && (mine || ab.isEditor) && (
          <button onClick={() => setColorFor(colorFor === fw.id ? null : fw.id)} aria-label="色" title="色">
            <Ico icon={IconPalette} size={14} />
          </button>
        )}
        {canMove && raw.reply?.to && (
          <button
            onClick={() => {
              const attached = !raw.reply!.attached;
              const at = attached ? {} : { x: Math.round(fw.x + 40), y: Math.round(fw.y + 24) };
              if (ab.isEditor) store.update(fw.id, { reply: { ...raw.reply!, attached }, ...at });
              else void act(() => repliesApi.update(ab.boardId, fw.id, { attached, ...at }));
            }}
            aria-label={raw.reply.attached ? "列から外す" : "返信の列に戻す"}
            title={raw.reply.attached ? "列から外す" : "返信の列に戻す"}
          >
            <Ico icon={raw.reply.attached ? IconUnlink : IconArrowBackUp} size={14} />
          </button>
        )}
        {isRoot && ab.loggedIn && (ab.isEditor || wroteHere) && (
          <button
            onClick={() => void act(() => repliesApi.resolve(ab.boardId, fw.id, !rootW?.reply?.resolvedAt), rootW?.reply?.resolvedAt ? "未解決に戻しました" : "解決にしました")}
            title={rootW?.reply?.resolvedAt ? "未解決に戻す" : "解決"}
          >
            <Ico icon={IconCircleCheck} size={14} /> {rootW?.reply?.resolvedAt ? "未解決に戻す" : "解決"}
          </button>
        )}
        {isReply && (mine || ab.isEditor || ab.isAdmin) && (
          <button onClick={() => confirm("この返信を消しますか？") && void act(() => repliesApi.remove(ab.boardId, fw.id))} aria-label="消す" title="消す">
            <Ico icon={IconTrash} size={14} />
          </button>
        )}
        {colorFor === fw.id && (
          <div className="reply-colors" role="group" aria-label="色">
            {PALETTE.map((c) => (
              <button
                key={c.id}
                className="swatch"
                style={{ background: c.light }}
                aria-label={c.name}
                onClick={() => {
                  setColorFor(null);
                  if (ab.isEditor) store.update(fw.id, { props: { ...raw.props, color: c.id } });
                  else void act(() => repliesApi.update(ab.boardId, fw.id, { color: c.id }));
                }}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="reply-layer">
      {lines.length > 0 && (
        <svg className="reply-lines" width={camera.viewW} height={camera.viewH}>
          {lines}
        </svg>
      )}
      {badges}
      {tools}
      {placing && (
        <div
          className="comment-place"
          onPointerDown={(e) => {
            e.preventDefault();
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const p = camera.toWorld(e.clientX - r.left, e.clientY - r.top);
            setPlacing(false);
            setCompose({ kind: "new", x: Math.round(p.x), y: Math.round(p.y) });
          }}
        >
          <span className="comment-place-hint">メモを置く場所をクリック (Esc でやめる)</span>
        </div>
      )}
      {compose && <ComposerAt store={store} camera={camera} ab={ab} compose={compose} onDone={() => setCompose(null)} onToast={onToast} />}
    </div>
  );
}

/** The writing place: under the column it will join, at the note's point, or over the reply being changed. */
function ComposerAt({ store, camera, ab, compose, onDone, onToast }: { store: BoardStore; camera: Camera; ab: ReplyAbilities; compose: Compose; onDone(): void; onToast(t: string, e?: boolean): void }) {
  let wx: number;
  let wy: number;
  if (compose.kind === "edit") {
    const w = store.widgets.get(compose.id);
    if (!w) return null;
    wx = w.x;
    wy = w.y;
  } else if (compose.to) {
    const anchor = anchorOf(store, compose.to);
    const col = store.layout.columns.get(anchor);
    const a = store.widgets.get(anchor);
    if (!a) return null;
    wx = col ? col.x : a.x + a.w + REPLY_LAYOUT.gap;
    wy = col ? col.bottom : a.y;
  } else {
    wx = compose.x ?? 0;
    wy = compose.y ?? 0;
  }
  const left = Math.min(Math.max(8, (wx - camera.x) * camera.zoom), window.innerWidth - 300);
  const top = Math.min(Math.max(64, (wy - camera.y) * camera.zoom), window.innerHeight - 380);
  return (
    <div className="reply-compose-at" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
      <ReplyComposer store={store} ab={ab} compose={compose} onDone={onDone} onToast={onToast} />
    </div>
  );
}

const DRAFTS = "hiroba:reply-draft";
const LAST_COLOR = "hiroba:reply-color";

export function ReplyComposer({ store, ab, compose, onDone, onToast }: { store: BoardStore; ab: ReplyAbilities; compose: Compose; onDone(): void; onToast(t: string, e?: boolean): void }) {
  const editing = compose.kind === "edit" ? store.raw.get(compose.id) : undefined;
  const ep = editing ? replyProps(editing) : undefined;
  const to = compose.kind === "new" ? compose.to : undefined;
  const target = to ? store.raw.get(to) : undefined;
  const draftKey = compose.kind === "new" ? `${DRAFTS}:${ab.boardId}:${to ?? "memo"}` : null;
  const saved = useMemo(() => {
    try {
      return draftKey ? (JSON.parse(localStorage.getItem(draftKey) ?? "null") as { text: string; images: string[] } | null) : null;
    } catch {
      return null;
    }
  }, [draftKey]);
  const [text, setText] = useState(ep?.text ?? saved?.text ?? "");
  const [images, setImages] = useState<string[]>(ep?.images ?? saved?.images ?? []);
  const [color, setColor] = useState(ep?.color ?? localStorage.getItem(LAST_COLOR) ?? "yellow");
  // a reply to a reply joins that thread's place; a new thread chooses (members only)
  const inMembers = target?.type === "reply" ? store.membersIds.has(target.id) : false;
  const [scope, setScope] = useState<ReplyScope>(inMembers ? "members" : "board");
  const choosesScope = compose.kind === "new" && ab.isMember && target?.type !== "reply";
  const effectiveScope: ReplyScope = compose.kind === "edit" ? (store.membersIds.has(compose.id) ? "members" : "board") : choosesScope ? scope : inMembers ? "members" : "board";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const n = ref.current?.value.length ?? 0;
    ref.current?.setSelectionRange(n, n);
  }, []);

  // keep the draft on the device while writing
  useEffect(() => {
    if (!draftKey) return;
    try {
      if (text.trim() || images.length) localStorage.setItem(draftKey, JSON.stringify({ text, images }));
      else localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
  }, [draftKey, text, images]);

  // ---- @mentions ----
  const members = useMembers(ab.boardId, ab.loggedIn);
  const [picked, setPicked] = useState<Member[]>([]);
  useEffect(() => {
    if (ep?.mentions?.length && members.length) setPicked(members.filter((m) => ep.mentions.includes(m.id)));
  }, [members]); // eslint-disable-line react-hooks/exhaustive-deps
  const [query, setQuery] = useState<{ at: number; q: string } | null>(null);
  const [active, setActive] = useState(0);
  const suggestions = query ? members.filter((m) => m.id !== ab.me && m.displayName.toLowerCase().includes(query.q.toLowerCase())).slice(0, 6) : [];
  const look = (value: string, caret: number) => {
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(value.slice(0, caret));
    setQuery(m ? { at: caret - m[2]!.length - 1, q: m[2]! } : null);
    setActive(0);
  };
  const pick = (m: Member) => {
    if (!query) return;
    const caret = ref.current?.selectionStart ?? text.length;
    setText(`${text.slice(0, query.at)}@${m.displayName} ${text.slice(caret)}`);
    setPicked((p) => (p.some((x) => x.id === m.id) ? p : [...p, m]));
    setQuery(null);
    const pos = query.at + m.displayName.length + 2;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  // ---- the link card draft ----
  const url = firstUrl(text);
  const [dismissed, setDismissed] = useState<string | null>(ep && !ep.link && firstUrl(ep.text) ? firstUrl(ep.text) : null);
  const [card, setCard] = useState<LinkPreview | null>(null);
  useEffect(() => {
    setCard(null);
    if (!url || url === dismissed) return;
    if (ep?.link?.url === url) {
      setCard({ url, ok: true, title: ep.link.title ?? "", description: ep.link.description ?? "", siteName: ep.link.siteName ?? "", image: null });
      return;
    }
    const t = setTimeout(() => {
      embedApi.preview(url).then(
        (p) => setCard(p),
        () => setCard({ url, ok: false, title: "", description: "", siteName: "", image: null }),
      );
    }, 500);
    return () => clearTimeout(t);
  }, [url, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- images ----
  const addFiles = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return;
    if (!ab.canAttach) return setError("このボードでは画像を付けられません");
    const room = REPLY_LIMITS.images - images.length;
    if (room <= 0) return setError(`画像は ${REPLY_LIMITS.images} 枚までです`);
    setError("");
    for (const f of imgs.slice(0, room)) {
      setUploading((n) => n + 1);
      try {
        const { image } = await repliesApi.image(ab.boardId, f);
        setImages((l) => (l.includes(image.hash) || l.length >= REPLY_LIMITS.images ? l : [...l, image.hash]));
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const empty = !text.trim() && !images.length;
  const send = async () => {
    if (empty || busy || uploading) return;
    setBusy(true);
    setError("");
    const body = text.replace(/\r\n/g, "\n").trim();
    const mentions = picked.filter((m) => body.includes(`@${m.displayName}`)).map((m) => m.id);
    const link = url && url !== dismissed ? url : null;
    try {
      if (compose.kind === "edit") await repliesApi.update(ab.boardId, compose.id, { text: body, mentions, images, link, color });
      else {
        await repliesApi.create(ab.boardId, { to, scope: effectiveScope, text: body, mentions, images, link, color, ...(to ? {} : { x: compose.x, y: compose.y }) });
        if (draftKey) localStorage.removeItem(draftKey);
        if (!ab.loggedIn) onToast("返信を貼りました");
      }
      try {
        localStorage.setItem(LAST_COLOR, color);
      } catch {
        /* ignore */
      }
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const title = compose.kind === "edit" ? "返信を直す" : to ? (target?.type === "reply" ? `${replyAuthorName(replyProps(target))} さんへの返信` : "返信") : "メモ";
  return (
    <div
      className="reply-compose"
      style={{ background: PALETTE.find((c) => c.id === color)?.light }}
      role="dialog"
      aria-label={title}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && (e.preventDefault(), e.stopPropagation())}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="row-between">
        <strong className="small">
          {effectiveScope === "members" && <Ico icon={IconLock} size={12} label="メンバーだけ" />} {title}
        </strong>
        <button className="ghost" onClick={onDone} aria-label="やめる">
          <Ico icon={IconX} size={14} />
        </button>
      </div>
      {choosesScope && (
        <div className="reply-scope" role="radiogroup" aria-label="見える人">
          <label>
            <input type="radio" checked={scope === "board"} onChange={() => setScope("board")} /> ボードに見せる
          </label>
          <label>
            <input type="radio" checked={scope === "members"} onChange={() => setScope("members")} /> メンバーだけ
          </label>
        </div>
      )}
      <div className="comment-compose">
        <textarea
          ref={ref}
          value={text}
          placeholder={members.length ? "返信を書く (@ で人を呼ぶ)" : "返信を書く"}
          maxLength={REPLY_LIMITS.text}
          rows={3}
          aria-label="本文"
          onChange={(e) => {
            setText(e.target.value);
            look(e.target.value, e.target.selectionStart);
          }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.some((f) => f.type.startsWith("image/"))) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (suggestions.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                pick(suggestions[active]!);
                return;
              }
              if (e.key === "Escape") {
                setQuery(null);
                return;
              }
            }
            if (e.key === "Escape") return onDone();
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {suggestions.length > 0 && (
          <ul className="mention-list" role="listbox" aria-label="メンションする人">
            {suggestions.map((m, i) => (
              <li key={m.id}>
                <button
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? "on" : ""}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(m);
                  }}
                >
                  @{m.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {(images.length > 0 || uploading > 0) && (
        <div className="reply-images edit">
          {images.map((h) => (
            <span key={h} className="reply-thumb">
              <img src={`${ab.assetsUrl}/assets/${h}/256`} alt="" />
              <button className="ghost" aria-label="この画像を外す" onClick={() => setImages((l) => l.filter((x) => x !== h))}>
                <Ico icon={IconX} size={12} />
              </button>
            </span>
          ))}
          {uploading > 0 && <span className="small muted">アップロード中…</span>}
        </div>
      )}
      {url && url !== dismissed && (
        <div className="reply-card draft">
          <span className="reply-card-title">{card?.title || url}</span>
          {card?.siteName && <span className="reply-card-site">{card.siteName}</span>}
          <button className="ghost" aria-label="リンクカードを付けない" onClick={() => setDismissed(url)}>
            <Ico icon={IconX} size={12} />
          </button>
        </div>
      )}
      <div className="reply-compose-row">
        <div className="reply-colors inline" role="radiogroup" aria-label="色">
          {PALETTE.map((c) => (
            <button key={c.id} role="radio" aria-checked={color === c.id} className={`swatch${color === c.id ? " on" : ""}`} style={{ background: c.light }} aria-label={c.name} onClick={() => setColor(c.id)} />
          ))}
        </div>
        {ab.canAttach && (
          <>
            <button className="ghost" onClick={() => fileRef.current?.click()} aria-label="画像" title="画像 (貼り付け・ドラッグでも付けられます)" disabled={images.length >= REPLY_LIMITS.images}>
              <Ico icon={IconPhoto} size={16} />
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => (void addFiles([...(e.target.files ?? [])]), (e.target.value = ""))} />
          </>
        )}
      </div>
      {effectiveScope === "board" && ab.publicBoard && <p className="small muted">公開ページに名前と一緒に出ます</p>}
      {error && <p className="error small">{error}</p>}
      <div className="row-between">
        <span className="small muted">Ctrl+Enter で貼る</span>
        <button className="primary" onClick={send} disabled={busy || empty || uploading > 0}>
          {compose.kind === "edit" ? "直す" : "貼る"}
        </button>
      </div>
    </div>
  );
}

// ---- the side list ----

interface ThreadRow {
  root: WidgetData;
  count: number;
  last: number;
  /** the newest by someone else (for "新着") */
  lastOther: number;
  resolved: boolean;
  members: boolean;
  /** what the thread answers ("" for a note) */
  subject: string;
  gone: boolean;
}

export function RepliesPanel({
  store,
  ab,
  readAt,
  onGo,
  onAddNote,
  onClose,
}: {
  store: BoardStore;
  ab: ReplyAbilities;
  readAt: number | null;
  onGo(replyId: string): void;
  onAddNote(): void;
  onClose(): void;
}) {
  const version = useStoreVersion(store);
  const [showResolved, setShowResolved] = useState(false);
  const rows = useMemo(() => {
    const byRoot = new Map<string, ThreadRow>();
    for (const id of store.replyIds) {
      const w = store.raw.get(id);
      const root = w?.reply?.root;
      if (!w || !root) continue;
      const rw = store.raw.get(root);
      if (!rw) continue;
      let row = byRoot.get(root);
      if (!row) {
        const target = rw.reply?.to ? store.raw.get(rw.reply.to) : undefined;
        row = {
          root: rw,
          count: 0,
          last: 0,
          lastOther: 0,
          resolved: !!rw.reply?.resolvedAt,
          members: store.membersIds.has(root),
          subject: target ? widgetExcerpt(target, 30) : "",
          gone: !!rw.reply?.to && !target,
        };
        byRoot.set(root, row);
      }
      if (!replyProps(w).deleted) row.count++;
      row.last = Math.max(row.last, w.createdAt);
      if (replyProps(w).author?.id !== ab.me) row.lastOther = Math.max(row.lastOther, w.createdAt);
    }
    return [...byRoot.values()].sort((a, b) => b.last - a.last);
  }, [store, version, ab.me]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = rows.filter((r) => showResolved || !r.resolved);
  const resolvedCount = rows.filter((r) => r.resolved).length;
  return (
    <aside className="comments-panel" aria-label="返信の一覧">
      <div className="row-between">
        <strong>
          <Ico icon={IconMessageDots} size={18} /> 返信
        </strong>
        <button className="ghost" onClick={onClose} aria-label="返信の一覧を閉じる">
          <Ico icon={IconX} />
        </button>
      </div>
      {ab.canReply && (
        <button className="primary comments-add" onClick={onAddNote}>
          <Ico icon={IconNote} />
          メモを置く
        </button>
      )}
      {ab.canReply && <p className="small muted">部品を選んで「返信」(キーボードの R) でも書けます。</p>}
      {list.length === 0 ? (
        <p className="small muted">{rows.length ? "未解決の返信はありません。" : "まだ返信はありません。"}</p>
      ) : (
        <ul className="comments-threads">
          {list.map((r) => {
            const p = replyProps(r.root);
            const fresh = readAt !== null && r.lastOther > readAt;
            return (
              <li key={r.root.id}>
                <button className={r.resolved ? "resolved" : ""} onClick={() => onGo(r.root.id)}>
                  <span className="comment-meta">
                    {r.members && <Ico icon={IconLock} size={12} label="メンバーだけ" />}
                    <strong>{replyAuthorName(p)}</strong> <span className="muted">{replyDate(r.last)}</span>
                    {r.count > 1 && <span className="badge">{r.count}</span>}
                    {fresh && <span className="badge new">新着</span>}
                    {r.resolved && <span className="badge done">解決済み</span>}
                  </span>
                  {r.subject && <span className="small muted">「{r.subject}」へ</span>}
                  <span className="comments-snippet">{p.deleted ? "(削除された返信)" : <MentionText text={p.text || (p.images?.length ? "(画像)" : "")} mentions={p.mentions ?? []} />}</span>
                  {r.gone && <span className="small muted">(付いていた部品は消えています)</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {resolvedCount > 0 && (
        <label className="row small">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> 解決済み ({resolvedCount}) も表示
        </label>
      )}
    </aside>
  );
}

/** An image of a reply, shown large. */
export function ImageLightbox({ src, onClose }: { src: string; onClose(): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="lightbox" role="dialog" aria-label="画像" onClick={onClose}>
      <img src={src} alt="" />
    </div>
  );
}
