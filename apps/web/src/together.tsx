/**
 * Reactions and dot votes on the open board (M9, D66・D67).
 *
 * One store per board session keeps what the server says (reactions per
 * widget, the current dot vote) and tells each widget when its own part
 * changed, so a reaction on one sticky does not re-render the board.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { IconMoodPlus } from "@tabler/icons-react";
import { REACTABLE_TYPES, REACTION_EMOJIS, type WidgetData } from "@hiroba/shared";
import { errorMessage, togetherApi, type DotVoteState, type ReactionSummary } from "./api.ts";
import type { ServerEvent } from "./sync.ts";
import { Ico } from "./icons.tsx";

type Listener = () => void;

export class TogetherStore {
  reactions = new Map<string, ReactionSummary>();
  me: string | null = null;
  dot: DotVoteState = { session: null };
  error = "";
  private readonly byWidget = new Map<string, Set<Listener>>();
  private readonly all = new Set<Listener>();
  private version = 0;

  constructor(
    readonly boardId: string,
    /** this visitor may react / vote (identity and guest policy) */
    readonly canReact: boolean,
    readonly canVote: boolean,
    readonly online: boolean,
  ) {}

  subscribe(id: string | null, l: Listener): () => void {
    const set = id ? (this.byWidget.get(id) ?? this.byWidget.set(id, new Set()).get(id)!) : this.all;
    set.add(l);
    return () => void set.delete(l);
  }
  getVersion = () => this.version;
  private emit(ids?: Iterable<string>) {
    this.version++;
    if (ids) for (const id of ids) this.byWidget.get(id)?.forEach((l) => l());
    else this.byWidget.forEach((s) => s.forEach((l) => l()));
    this.all.forEach((l) => l());
  }

  async load() {
    if (!this.online) return;
    try {
      const [r, d] = await Promise.all([togetherApi.reactions(this.boardId), togetherApi.dotVotes(this.boardId)]);
      this.reactions = new Map(Object.entries(r.reactions));
      this.me = r.me;
      this.dot = d;
      this.emit();
    } catch {
      /* the board may be gone; widgets show nothing extra */
    }
  }

  private dotTimer: ReturnType<typeof setTimeout> | null = null;
  onEvent(e: ServerEvent) {
    if (e.type === "synced") void this.load();
    if (e.type === "reactions" && typeof e.widgetId === "string") {
      this.reactions.set(e.widgetId, (e.summary as ReactionSummary) ?? {});
      this.emit([e.widgetId]);
    }
    if (e.type === "dotvote") {
      // many people vote at once: one fetch for a burst
      if (this.dotTimer) clearTimeout(this.dotTimer);
      this.dotTimer = setTimeout(() => void this.refreshDots(), 150);
    }
  }

  async refreshDots() {
    try {
      this.setDot(await togetherApi.dotVotes(this.boardId));
    } catch {
      /* keep what we have */
    }
  }

  setDot(d: DotVoteState) {
    this.dot = d;
    this.emit();
  }

  async toggle(widgetId: string, emoji: string) {
    const mine = !!this.me && !!this.reactions.get(widgetId)?.[emoji]?.some((x) => x.key === this.me);
    try {
      const r = await togetherApi.react(this.boardId, widgetId, emoji, !mine);
      this.reactions.set(widgetId, r.summary);
      this.error = "";
      this.emit([widgetId]);
    } catch (e) {
      this.error = errorMessage(e);
      this.emit([widgetId]);
    }
  }

  async dotVote(widgetId: string, add: boolean) {
    try {
      this.setDot(await togetherApi.dot(this.boardId, widgetId, add));
      this.error = "";
    } catch (e) {
      this.error = errorMessage(e);
      this.emit([widgetId]);
    }
  }
}

export const TogetherContext = createContext<{ store: TogetherStore; reactionsOn: boolean; frames: (id: string) => WidgetData | undefined } | null>(null);

/** Re-render when this widget's reactions or the dot vote change. */
function useTogether(id: string | null) {
  const ctx = useContext(TogetherContext);
  useSyncExternalStore(
    (l) => ctx?.store.subscribe(id, l) ?? (() => {}),
    () => ctx?.store.getVersion() ?? 0,
  );
  return ctx;
}

/** Whole-board view of the together store (the dot-vote bar and results). */
export function useTogetherStore() {
  return useTogether(null);
}

const centerInside = (w: WidgetData, f: WidgetData) => {
  const cx = w.x + w.w / 2;
  const cy = w.y + w.h / 2;
  return cx >= f.x && cy >= f.y && cx <= f.x + f.w && cy <= f.y + f.h;
};

/** Can this widget take dot votes in the current session? */
export function dotTarget(w: WidgetData, frameId: string | null | undefined, frame: WidgetData | undefined) {
  if (!REACTABLE_TYPES.includes(w.type)) return false;
  if (!frameId) return true;
  return w.id !== frameId && !!frame && centerInside(w, frame);
}

/** Reactions under a widget, and its dot-vote badge while a dot vote runs. */
export function WidgetExtras({ w }: { w: WidgetData }) {
  const ctx = useTogether(w.id);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (!picking) return;
    const close = () => setPicking(false);
    const t = setTimeout(() => window.addEventListener("pointerdown", close, { once: true }), 0);
    return () => (clearTimeout(t), window.removeEventListener("pointerdown", close));
  }, [picking]);
  if (!ctx || !REACTABLE_TYPES.includes(w.type)) return null;
  const { store, reactionsOn } = ctx;
  const summary = store.reactions.get(w.id) ?? {};
  const shown = REACTION_EMOJIS.filter((e) => (summary[e]?.length ?? 0) > 0);
  const d = store.dot;
  const s = d.session;
  const inSession = !!s && dotTarget(w, s.frameId, s.frameId ? ctx.frames(s.frameId) : undefined);
  const myDots = d.mine?.[w.id] ?? 0;
  const total = d.counts?.[w.id];
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      {reactionsOn && (shown.length > 0 || store.canReact) && (
        <div className={`reactions w-live${shown.length ? "" : " none-yet"}`} onPointerDown={stop} onDoubleClick={stop}>
          {shown.map((e) => {
            const who = summary[e]!;
            const mine = !!store.me && who.some((x) => x.key === store.me);
            return (
              <button
                key={e}
                className={`react-chip${mine ? " mine" : ""}`}
                title={who.map((x) => x.name).join("、")}
                aria-label={`${e} ${who.length} (${who.map((x) => x.name).join("、")})`}
                aria-pressed={mine}
                disabled={!store.canReact}
                onClick={() => void store.toggle(w.id, e)}
              >
                {e} <span>{who.length}</span>
              </button>
            );
          })}
          {store.canReact && (
            <span className="react-add-wrap">
              <button className="react-add" aria-label="リアクションを付ける" title="リアクション" aria-expanded={picking} onClick={() => setPicking((p) => !p)}>
                <Ico icon={IconMoodPlus} size={16} />
              </button>
              {picking && (
                <span className="react-picker" role="menu" onPointerDown={stop}>
                  {REACTION_EMOJIS.map((e) => (
                    <button key={e} role="menuitem" aria-label={e} onClick={() => (setPicking(false), void store.toggle(w.id, e))}>
                      {e}
                    </button>
                  ))}
                </span>
              )}
            </span>
          )}
        </div>
      )}
      {s && (inSession || (total ?? 0) > 0) && (
        <div className={`dot-badge w-live${myDots ? " mine" : ""}${s.active ? "" : " ended"}`} onPointerDown={stop} onDoubleClick={stop}>
          {s.active && inSession && store.canVote && (
            <>
              {myDots > 0 && (
                <button aria-label="1 点取り消す" title="1 点取り消す" onClick={() => void store.dotVote(w.id, false)}>
                  −
                </button>
              )}
              <button
                className="dot-add"
                aria-label="1 点入れる"
                title={(d.left ?? 0) > 0 ? "1 点入れる (右クリックで取り消し)" : "持ち点を使い切りました"}
                disabled={(d.left ?? 0) <= 0 || (s.maxPerWidget !== null && myDots >= s.maxPerWidget)}
                onClick={() => void store.dotVote(w.id, true)}
                onContextMenu={(e) => (e.preventDefault(), myDots > 0 && void store.dotVote(w.id, false))}
              >
                ●{myDots > 0 ? ` ${myDots}` : ""}
              </button>
            </>
          )}
          {total !== undefined && total !== null && total > 0 && <span className="dot-total" title="合計の点数">{total} 点</span>}
        </div>
      )}
    </>
  );
}
