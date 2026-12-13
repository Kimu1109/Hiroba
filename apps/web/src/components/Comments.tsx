/**
 * Comments (M4): pins on the board, a thread card for each, and a side list.
 * A thread pinned to a widget keeps its offset from the widget's corner and
 * follows it; one on empty board space stays at that point.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { WidgetData } from "@hiroba/shared";
import { IconCircleCheck, IconMessageCirclePlus, IconMessageDots, IconTrash, IconX } from "@tabler/icons-react";
import { api, commentsApi, errorMessage, type CommentThread, type Member } from "../api.ts";
import { useBoard } from "../board-context.tsx";
import type { Camera } from "../camera.ts";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? "たった今" : s < 3600 ? `${Math.floor(s / 60)} 分前` : s < 86400 ? `${Math.floor(s / 3600)} 時間前` : new Date(iso).toLocaleDateString();
};

/** Board comments, kept fresh by server pushes; also tells how many are unread. */
export function useComments(o: { boardId: string; online: boolean; me: string | null; loggedIn: boolean; onEvent(fn: (e: { type: string }) => void): () => void }) {
  const { boardId, online, me, loggedIn, onEvent } = o;
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [readAt, setReadAt] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!online) return;
    try {
      const r = await commentsApi.list(boardId);
      setThreads(r.threads);
      setReadAt(r.readAt);
    } catch {
      /* the board view shows connection problems already */
    }
  }, [boardId, online]);
  useEffect(() => void load(), [load]);
  useEffect(() => onEvent((e) => (e.type === "comments" || e.type === "synced") && void load()), [onEvent, load]);
  const unread = threads.reduce(
    (n, t) => n + (t.resolved ? 0 : t.comments.filter((c) => c.authorId !== me && (!readAt || c.createdAt > readAt)).length),
    0,
  );
  const markRead = useCallback(async () => {
    if (!online || !loggedIn) return;
    await commentsApi.read(boardId).catch(() => {});
    setReadAt(new Date().toISOString());
  }, [boardId, online, loggedIn]);
  return { threads, unread, load, markRead };
}

/** World position of a thread's pin, or null when its widget is gone. */
function pinAt(t: Pick<CommentThread, "widgetId" | "x" | "y">, store: BoardStore) {
  if (!t.widgetId) return { x: t.x, y: t.y };
  const w = store.widgets.get(t.widgetId);
  return w ? { x: w.x + t.x, y: w.y + t.y } : null;
}

/** The topmost widget under a world point (frames last: they sit behind everything). */
function widgetAt(store: BoardStore, x: number, y: number): WidgetData | undefined {
  const hits = [...store.widgets.values()].filter((w) => w.type !== "connector" && x >= w.x && y >= w.y && x <= w.x + w.w && y <= w.y + w.h);
  hits.sort((a, b) => (a.z < b.z ? -1 : 1));
  return hits.filter((w) => w.type !== "frame").at(-1) ?? hits.at(-1);
}

function useCameraTick(camera: Camera) {
  return useSyncExternalStore(
    useCallback((cb) => camera.onChange(cb), [camera]),
    () => `${camera.x},${camera.y},${camera.zoom}`,
  );
}

export function CommentsLayer({
  store,
  camera,
  threads,
  showResolved,
  open,
  setOpen,
  placing,
  setPlacing,
  canWrite,
  reload,
}: {
  store: BoardStore;
  camera: Camera;
  threads: CommentThread[];
  showResolved: boolean;
  open: string | null;
  setOpen(id: string | null): void;
  placing: boolean;
  setPlacing(b: boolean): void;
  canWrite: boolean;
  reload(): Promise<void>;
}) {
  useCameraTick(camera);
  const board = useBoard();
  const [draft, setDraft] = useState<{ widgetId?: string; x: number; y: number; wx: number; wy: number } | null>(null);
  const screen = (p: { x: number; y: number }) => ({ left: (p.x - camera.x) * camera.zoom, top: (p.y - camera.y) * camera.zoom });
  const shown = threads.filter((t) => !t.resolved || showResolved || t.id === open);
  const openThread = threads.find((t) => t.id === open);
  const openPos = openThread && pinAt(openThread, store);

  return (
    <div className="comment-layer">
      {placing && (
        <div
          className="comment-place"
          onPointerDown={(e) => {
            e.preventDefault();
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const p = camera.toWorld(e.clientX - r.left, e.clientY - r.top);
            const w = widgetAt(store, p.x, p.y);
            setDraft(w && w.type !== "frame" ? { widgetId: w.id, x: p.x - w.x, y: p.y - w.y, wx: p.x, wy: p.y } : { x: p.x, y: p.y, wx: p.x, wy: p.y });
            setPlacing(false);
            setOpen(null);
          }}
        >
          <span className="comment-place-hint">コメントを付ける場所をクリック (Esc でやめる)</span>
        </div>
      )}
      {shown.map((t, i) => {
        const p = pinAt(t, store);
        if (!p) return null;
        return (
          <button
            key={t.id}
            className={`comment-pin${t.resolved ? " resolved" : ""}${t.id === open ? " on" : ""}`}
            style={screen(p)}
            onClick={() => setOpen(t.id === open ? null : t.id)}
            aria-label={`コメント ${i + 1}: ${t.comments[0]?.body ?? ""}`}
          >
            {t.comments.length}
          </button>
        );
      })}
      {draft && (
        <ThreadCard style={screen({ x: draft.wx, y: draft.wy })} onClose={() => setDraft(null)}>
          <Composer
            autoFocus
            placeholder="コメントを書く"
            onSend={async (body, mentions) => {
              await commentsApi.create(board!.boardId, { widgetId: draft.widgetId, x: draft.x, y: draft.y, body, mentions });
              setDraft(null);
              await reload();
            }}
          />
        </ThreadCard>
      )}
      {openThread && openPos && (
        <ThreadCard style={screen(openPos)} onClose={() => setOpen(null)}>
          <Thread thread={openThread} canWrite={canWrite} reload={reload} onResolved={() => !showResolved && setOpen(null)} />
        </ThreadCard>
      )}
    </div>
  );
}

function ThreadCard({ style, onClose, children }: { style: React.CSSProperties; onClose(): void; children: React.ReactNode }) {
  // keep the card on screen
  const left = Math.min(Math.max(8, Number(style.left) + 18), window.innerWidth - 336);
  const top = Math.min(Math.max(64, Number(style.top) - 10), window.innerHeight - 340);
  return (
    <div className="comment-card" style={{ left, top }} role="dialog" aria-label="コメント" onPointerDown={(e) => e.stopPropagation()}>
      <button className="ghost comment-card-close" onClick={onClose} aria-label="閉じる">
        <Ico icon={IconX} size={16} />
      </button>
      {children}
    </div>
  );
}

function Thread({ thread, canWrite, reload, onResolved }: { thread: CommentThread; canWrite: boolean; reload(): Promise<void>; onResolved(): void }) {
  const board = useBoard();
  const me = board?.user?.id ?? board?.guest?.id;
  const isOwner = board?.role === "owner" || !!board?.user?.isAdmin;
  const canResolve = !!board?.user && (board.role === "owner" || board.role === "editor" || thread.comments.some((c) => c.authorId === me));
  const [error, setError] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <>
      <ul className="comment-list">
        {thread.comments.map((c) => (
          <li key={c.id}>
            <div className="comment-meta">
              <strong>{c.author}</strong> <span className="muted">{ago(c.createdAt)}</span>
              {(c.authorId === me || isOwner) && (
                <button className="ghost comment-del" aria-label="このコメントを削除" onClick={() => confirm("このコメントを削除しますか？") && act(() => commentsApi.remove(board!.boardId, thread.id, c.id))}>
                  <Ico icon={IconTrash} size={14} />
                </button>
              )}
            </div>
            <div className="comment-body">
              <CommentBody text={c.body} mentions={c.mentions ?? []} />
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="error small">{error}</p>}
      {canResolve && (
        <button
          className="comment-resolve"
          onClick={() =>
            act(async () => {
              await commentsApi.resolve(board!.boardId, thread.id, !thread.resolved);
              if (!thread.resolved) onResolved(); // a resolved thread leaves the board (unless resolved ones are shown)
            })
          }
        >
          <Ico icon={IconCircleCheck} size={16} />
          {thread.resolved ? "未解決に戻す" : "解決済みにする"}
        </button>
      )}
      {canWrite ? (
        <Composer placeholder="返信" onSend={(body, mentions) => act(() => commentsApi.reply(board!.boardId, thread.id, body, mentions))} />
      ) : (
        <p className="small muted">ログインすると返信できます。</p>
      )}
    </>
  );
}

// members of the board, for @mention suggestions (logged-in people only; others get none)
const memberCache = new Map<string, Promise<Member[]>>();
export function useMembers(boardId: string | undefined, enabled: boolean): Member[] {
  const [list, setList] = useState<Member[]>([]);
  useEffect(() => {
    if (!boardId || !enabled) return;
    let p = memberCache.get(boardId);
    if (!p) {
      p = api.members(boardId).then((r) => r.members, () => []);
      memberCache.set(boardId, p);
    }
    let on = true;
    void p.then((l) => on && setList(l));
    return () => {
      on = false;
    };
  }, [boardId, enabled]);
  return list;
}

/** "@name" of each mentioned member, highlighted. */
function CommentBody({ text, mentions }: { text: string; mentions: string[] }) {
  const board = useBoard();
  const members = useMembers(board?.boardId, !!board?.user && mentions.length > 0);
  const names = members.filter((m) => mentions.includes(m.id)).map((m) => `@${m.displayName}`);
  if (!names.length) return <>{text}</>;
  const re = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length).join("|")})`, "g");
  return (
    <>
      {text.split(re).map((part, i) => (names.includes(part) ? <mark key={i} className="mention">{part}</mark> : part))}
    </>
  );
}

function Composer({ placeholder, onSend, autoFocus }: { placeholder: string; onSend(body: string, mentions: string[]): Promise<void>; autoFocus?: boolean }) {
  const board = useBoard();
  const members = useMembers(board?.boardId, !!board?.user);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Member[]>([]);
  const [query, setQuery] = useState<{ at: number; q: string } | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const me = board?.user?.id;
  const suggestions = query ? members.filter((m) => m.id !== me && m.displayName.toLowerCase().includes(query.q.toLowerCase())).slice(0, 6) : [];

  // an "@word" right before the caret opens the suggestions
  const look = (value: string, caret: number) => {
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(value.slice(0, caret));
    setQuery(m ? { at: caret - m[2]!.length - 1, q: m[2]! } : null);
    setActive(0);
  };
  const pick = (m: Member) => {
    if (!query) return;
    const caret = ref.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, query.at)}@${m.displayName} ${text.slice(caret)}`;
    setText(next);
    setPicked((p) => (p.some((x) => x.id === m.id) ? p : [...p, m]));
    setQuery(null);
    const pos = query.at + m.displayName.length + 2;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError("");
    try {
      // only the mentions still in the text
      await onSend(body, picked.filter((m) => body.includes(`@${m.displayName}`)).map((m) => m.id));
      setText("");
      setPicked([]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="comment-compose">
      <textarea
        ref={ref}
        value={text}
        placeholder={members.length ? `${placeholder} (@ で人を呼ぶ)` : placeholder}
        maxLength={2000}
        rows={2}
        aria-label={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          look(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={(e) => {
          if (suggestions.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
              return;
            }
            if ((e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
              e.preventDefault();
              pick(suggestions[active]!);
              return;
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              setQuery(null);
              return;
            }
          }
          // Enter sends (not while composing Japanese); Shift+Enter is a new line
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <button className="primary" onClick={send} disabled={busy || !text.trim()}>
        送信
      </button>
      {suggestions.length > 0 && (
        <ul className="mention-list" role="listbox" aria-label="メンションする人">
          {suggestions.map((m, i) => (
            <li key={m.id}>
              <button
                role="option"
                aria-selected={i === active}
                className={i === active ? "on" : ""}
                onMouseDown={(e) => {
                  e.preventDefault(); // keep the text box focused
                  pick(m);
                }}
              >
                @{m.displayName}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** Side list of threads; click one to go to it. */
export function CommentsPanel({
  threads,
  store,
  showResolved,
  setShowResolved,
  onGo,
  onAdd,
  canWrite,
  onClose,
}: {
  threads: CommentThread[];
  store: BoardStore;
  showResolved: boolean;
  setShowResolved(b: boolean): void;
  onGo(t: CommentThread): void;
  onAdd(): void;
  canWrite: boolean;
  onClose(): void;
}) {
  const list = useMemo(
    () => [...threads].filter((t) => showResolved || !t.resolved).sort((a, b) => (a.comments.at(-1)!.createdAt < b.comments.at(-1)!.createdAt ? 1 : -1)),
    [threads, showResolved],
  );
  const resolvedCount = threads.filter((t) => t.resolved).length;
  return (
    <aside className="comments-panel" aria-label="コメント一覧">
      <div className="row-between">
        <strong>
          <Ico icon={IconMessageDots} size={18} /> コメント
        </strong>
        <button className="ghost" onClick={onClose} aria-label="コメントを閉じる">
          <Ico icon={IconX} />
        </button>
      </div>
      {canWrite && (
        <button className="primary comments-add" onClick={onAdd}>
          <Ico icon={IconMessageCirclePlus} />
          コメントを付ける
        </button>
      )}
      {list.length === 0 ? (
        <p className="small muted">{threads.length ? "未解決のコメントはありません。" : "まだコメントはありません。"}</p>
      ) : (
        <ul className="comments-threads">
          {list.map((t) => {
            const first = t.comments[0]!;
            const gone = !!t.widgetId && !store.widgets.has(t.widgetId);
            return (
              <li key={t.id}>
                <button className={t.resolved ? "resolved" : ""} onClick={() => !gone && onGo(t)} disabled={gone}>
                  <span className="comment-meta">
                    <strong>{first.author}</strong> <span className="muted">{ago(t.comments.at(-1)!.createdAt)}</span>
                    {t.comments.length > 1 && <span className="badge">{t.comments.length}</span>}
                    {t.resolved && <span className="badge done">解決済み</span>}
                  </span>
                  <span className="comments-snippet">{first.body}</span>
                  {gone && <span className="small muted">(付いていた部品は削除されました)</span>}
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

export { pinAt };
