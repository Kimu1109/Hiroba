/**
 * M9 panels: settings of checklists, polls and timers in the inspector,
 * "make a checklist from these stickies", and the dot-vote bar (D63〜D67).
 */
import { useState } from "react";
import { IconCircleDot, IconDownload, IconListCheck, IconPlus, IconTrash, IconX } from "@tabler/icons-react";
import { zBetween, type WidgetData } from "@hiroba/shared";
import { errorMessage, togetherApi } from "../api.ts";
import type { BoardStore } from "../store.ts";
import { useTogetherStore } from "../together.tsx";
import { Ico } from "../icons.tsx";
import type { PollProps } from "./VoteWidget.tsx";
import type { TimerProps } from "./TimerWidget.tsx";

const optId = () => `o${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export function TodoEditor({ w, store }: { w: WidgetData; store: BoardStore }) {
  const set = (patch: Record<string, unknown>) => store.update(w.id, { props: { ...w.props, ...patch } });
  return (
    <>
      <label className="row">
        タイトル
        <input value={String(w.props.title ?? "")} maxLength={100} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label className="row">
        <input type="checkbox" checked={w.props.doneLast !== false} onChange={(e) => set({ doneLast: e.target.checked })} />
        完了した項目を下にまとめる
      </label>
      <label className="row">
        <input type="checkbox" checked={w.props.hideDone === true} onChange={(e) => set({ hideDone: e.target.checked })} />
        完了した項目を隠す
      </label>
    </>
  );
}

/** Selected stickies → a new checklist with their text as items (the stickies stay). */
export function StickiesToChecklist({ stickies, store, onDone }: { stickies: WidgetData[]; store: BoardStore; onDone(id: string): void }) {
  return (
    <div className="row">
      <button
        onClick={() => {
          const sorted = [...stickies].sort((a, b) => a.y - b.y || a.x - b.x);
          let order: string | undefined;
          const items = Object.fromEntries(
            sorted
              .map((s) => (s.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500))
              .filter(Boolean)
              .slice(0, 200)
              .map((text, i) => [`i${i}${Date.now().toString(36)}`, { text, done: false, order: (order = zBetween(order, undefined)) }]),
          );
          const right = Math.max(...stickies.map((s) => s.x + s.w));
          const top = Math.min(...stickies.map((s) => s.y));
          const h = Math.min(800, 90 + Object.keys(items).length * 36);
          onDone(store.create({ type: "todo", x: right + 40, y: top, w: 360, h, props: { title: "チェックリスト" }, items }));
        }}
      >
        <Ico icon={IconListCheck} />
        チェックリストにする
      </button>
    </div>
  );
}

export function VoteEditor({ w, store, boardId }: { w: WidgetData; store: BoardStore; boardId: string }) {
  const p = w.props as unknown as PollProps;
  const [error, setError] = useState("");
  const set = (patch: Partial<PollProps>) => {
    const next: Record<string, unknown> = { ...p, ...patch };
    if (next.closesAt === undefined) delete next.closesAt;
    next.maxChoices = Math.min(Number(next.maxChoices) || 1, (next.options as unknown[]).length);
    store.update(w.id, { props: next });
  };
  const local = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  return (
    <div className="vote-editor">
      <label className="row">
        質問
        <input value={p.question} maxLength={200} placeholder="何を決めますか?" onChange={(e) => set({ question: e.target.value })} />
      </label>
      <div className="small muted">選択肢</div>
      {p.options.map((o, i) => (
        <div className="row" key={o.id}>
          <input
            value={o.label}
            maxLength={100}
            aria-label={`選択肢 ${i + 1}`}
            onChange={(e) => set({ options: p.options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)) })}
          />
          <button
            aria-label="選択肢を消す"
            title="選択肢を消す (入っていた票も消えます)"
            disabled={p.options.length <= 2}
            onClick={async () => {
              if (!confirm(`「${o.label || "選択肢"}」を消しますか? この選択肢に入った票も消えます。`)) return;
              set({ options: p.options.filter((x) => x.id !== o.id) });
              // after the document has the change, the server forgets the votes
              setTimeout(() => void togetherApi.prunePoll(boardId, w.id).catch((e) => setError(errorMessage(e))), 800);
            }}
          >
            <Ico icon={IconTrash} size={16} />
          </button>
        </div>
      ))}
      <div className="row">
        <button disabled={p.options.length >= 20} onClick={() => set({ options: [...p.options, { id: optId(), label: `選択肢 ${p.options.length + 1}` }] })}>
          <Ico icon={IconPlus} size={16} /> 選択肢を足す
        </button>
      </div>
      <label className="row">
        1 人が選べる数
        <input type="number" min={1} max={p.options.length} value={p.maxChoices} onChange={(e) => set({ maxChoices: Math.max(1, Math.round(Number(e.target.value) || 1)) })} />
      </label>
      <label className="row">
        結果を見せる
        <select value={p.showResults} onChange={(e) => set({ showResults: e.target.value as PollProps["showResults"] })}>
          <option value="always">いつでも</option>
          <option value="after-vote">投票した後</option>
          <option value="after-close">締め切り後</option>
        </select>
      </label>
      <label className="row">
        <input type="checkbox" checked={p.anonymous} onChange={(e) => set({ anonymous: e.target.checked })} />
        無記名 (誰が投票したかを誰にも見せない)
      </label>
      <label className="row">
        締め切り
        <input type="datetime-local" value={p.closesAt ? local(p.closesAt) : ""} onChange={(e) => set({ closesAt: e.target.value ? new Date(e.target.value).getTime() : undefined })} />
      </label>
      <div className="row">
        <button onClick={() => set({ closed: !p.closed })}>{p.closed ? "受付を再開する" : "締め切る"}</button>
        <a className="button" href={togetherApi.pollCsvUrl(boardId, w.id)} download>
          <Ico icon={IconDownload} size={16} /> CSV
        </a>
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

export function TimerEditor({ w, store }: { w: WidgetData; store: BoardStore }) {
  const p = w.props as unknown as TimerProps;
  const seconds = Math.round((p.durationMs % 60_000) / 1000);
  const set = (patch: Partial<TimerProps>) => {
    const next: Record<string, unknown> = { ...p, ...patch };
    if (next.startedAt === undefined) delete next.startedAt;
    store.update(w.id, { props: next });
  };
  const idle = p.state === "idle";
  return (
    <>
      <label className="row">
        種類
        <select value={p.mode} disabled={!idle} onChange={(e) => set({ mode: e.target.value as TimerProps["mode"] })}>
          <option value="countdown">カウントダウン</option>
          <option value="stopwatch">ストップウォッチ</option>
        </select>
      </label>
      {p.mode === "countdown" && (
        <label className="row">
          時間
          <input
            type="number"
            min={0}
            max={1440}
            value={Math.floor(p.durationMs / 60_000)}
            aria-label="分"
            disabled={!idle}
            onChange={(e) => set({ durationMs: Math.max(1000, Math.min(24 * 3600_000, Math.round(Number(e.target.value) || 0) * 60_000 + seconds * 1000)) })}
          />
          分
          <input
            type="number"
            min={0}
            max={59}
            value={seconds}
            aria-label="秒"
            disabled={!idle}
            onChange={(e) => set({ durationMs: Math.max(1000, Math.min(24 * 3600_000, Math.floor(p.durationMs / 60_000) * 60_000 + Math.min(59, Math.max(0, Math.round(Number(e.target.value) || 0))) * 1000)) })}
          />
          秒
        </label>
      )}
      {!idle && <p className="small muted">時間と種類は、リセットすると変えられます</p>}
    </>
  );
}

// ---- dot votes (D67) ----

export function DotVoteDialog({ boardId, frames, onClose }: { boardId: string; frames: WidgetData[]; onClose(): void }) {
  const ctx = useTogetherStore();
  const [perPerson, setPerPerson] = useState(5);
  const [onePerWidget, setOnePerWidget] = useState(false);
  const [hide, setHide] = useState(false);
  const [frameId, setFrameId] = useState("");
  const [error, setError] = useState("");
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="ドット投票を始める">
        <h2>ドット投票を始める</h2>
        <p className="small muted">参加する人が持ち点を付箋などに配り、多いものから話し合います。</p>
        <label className="row">
          1 人の持ち点
          <input type="number" min={1} max={20} value={perPerson} onChange={(e) => setPerPerson(Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1))))} />
        </label>
        <label className="row">
          <input type="checkbox" checked={onePerWidget} onChange={(e) => setOnePerWidget(e.target.checked)} />
          1 つの部品には 1 点まで
        </label>
        <label className="row">
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
          終わるまで点数を隠す
        </label>
        <label className="row">
          対象
          <select value={frameId} onChange={(e) => setFrameId(e.target.value)}>
            <option value="">ボード全体</option>
            {frames.map((f) => (
              <option key={f.id} value={f.id}>
                フレーム「{String(f.props.title || "無題")}」の中
              </option>
            ))}
          </select>
        </label>
        {error && <p className="error small">{error}</p>}
        <div className="row-between">
          <button onClick={onClose}>やめる</button>
          <button
            className="primary"
            onClick={async () => {
              try {
                ctx?.store.setDot(await togetherApi.startDotVote(boardId, { perPerson, maxPerWidget: onePerWidget ? 1 : null, hideCounts: hide, frameId: frameId || null }));
                onClose();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            始める
          </button>
        </div>
      </div>
    </div>
  );
}

/** While a dot vote runs: points left, and (for editors) "end". After it: the ranking. */
export function DotVoteBar({ boardId, store, canManage, onJump }: { boardId: string; store: BoardStore; canManage: boolean; onJump(id: string): void }) {
  const ctx = useTogetherStore();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(true);
  const d = ctx?.store.dot;
  const s = d?.session;
  if (!ctx || !d || !s) return null;
  const label = (w: WidgetData | undefined) => (w ? String(w.text || w.props.title || w.props.alt || w.props.url || "(部品)").replace(/\s+/g, " ").slice(0, 40) : "(消えた部品)");
  const ranking = Object.entries(d.counts ?? {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const frame = s.frameId ? store.widgets.get(s.frameId) : undefined;
  return (
    <div className={`dotvote-bar${s.active ? " active" : ""}`} role="status">
      <div className="row-between">
        <span className="dotvote-title">
          <Ico icon={IconCircleDot} size={16} />
          {s.active ? "ドット投票中" : "ドット投票の結果"}
          {frame ? ` (「${String(frame.props.title || "無題")}」の中)` : ""}
        </span>
        <span className="row">
          {s.active && ctx.store.canVote && <strong className="dotvote-left">残り {d.left ?? 0} 点</strong>}
          {d.voters !== undefined && <span className="small muted">{d.voters} 人</span>}
          {canManage && s.active && <button onClick={() => void act(async () => ctx.store.setDot(await togetherApi.endDotVote(boardId)))}>終了</button>}
          {canManage && !s.active && <button onClick={() => void act(async () => ctx.store.setDot(await togetherApi.clearDotVote(boardId)))}>結果を消す</button>}
          {!s.active && (
            <button aria-label={open ? "結果を閉じる" : "結果を開く"} onClick={() => setOpen((o) => !o)}>
              {open ? <Ico icon={IconX} size={16} /> : "結果"}
            </button>
          )}
        </span>
      </div>
      {s.active && <p className="small muted">対象の部品の「●」を押すと 1 点、「−」で取り消し。{s.hideCounts ? "点数は終了まで隠れています。" : ""}{s.maxPerWidget ? " 1 つの部品には 1 点まで。" : ""}</p>}
      {!s.active && open && (
        <ol className="dotvote-ranking">
          {ranking.length === 0 && <li className="muted small">点は入りませんでした</li>}
          {ranking.map(([id, n]) => (
            <li key={id}>
              <button onClick={() => onJump(id)} disabled={!store.widgets.has(id)}>
                <strong>{n} 点</strong> {label(store.widgets.get(id))}
              </button>
            </li>
          ))}
        </ol>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

