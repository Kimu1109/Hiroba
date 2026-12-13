/**
 * Poll (M9, D64). The question and options are in the board document; votes
 * are on the server, which also decides what each person may see.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { IconCheck, IconLock } from "@tabler/icons-react";
import type { WidgetData } from "@hiroba/shared";
import { errorMessage, togetherApi, type PollState } from "../api.ts";
import { useBoard, useServerEvents } from "../board-context.tsx";
import { ICON, Ico, TOOL_ICONS } from "../icons.tsx";

export interface PollProps {
  question: string;
  options: { id: string; label: string }[];
  maxChoices: number;
  anonymous: boolean;
  showResults: "always" | "after-vote" | "after-close";
  closesAt?: number;
  closed: boolean;
}

const deadline = (ms: number) => new Date(ms).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function VoteWidget({ w }: { w: WidgetData }) {
  const board = useBoard();
  const p = w.props as unknown as PollProps;
  const [state, setState] = useState<PollState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    if (!board?.online) return;
    try {
      setState(await togetherApi.poll(board.boardId, w.id));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board?.boardId, board?.online, w.id]);

  // reload when the poll's settings change (options, closing, who sees results)
  const settings = JSON.stringify([p.options, p.closed, p.closesAt, p.showResults, p.anonymous]);
  useEffect(() => {
    void load();
  }, [load, settings]);
  // the deadline passes on its own
  useEffect(() => {
    if (!p.closesAt || p.closed || p.closesAt <= Date.now()) return;
    const t = setTimeout(() => (setNow(Date.now()), void load()), Math.min(p.closesAt - Date.now() + 500, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [p.closesAt, p.closed, load]);

  useServerEvents(
    (e) => {
      if (e.type === "synced") void load();
      if (e.type === "poll" && e.widgetId === w.id) {
        // many votes at once: one fetch per burst
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void load(), 200);
      }
    },
    [w.id, load],
  );

  const canVote = !!board?.user || (!!board?.guest && board.guestPolicy.canVote);
  const closed = state?.closed ?? (p.closed || (!!p.closesAt && p.closesAt <= now));
  const mine = state?.mine ?? [];
  const counts = state?.counts ?? null;
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  const max = counts ? Math.max(1, ...Object.values(counts)) : 1;

  const toggle = async (optionId: string) => {
    if (!board || busy || closed || !canVote) return;
    setBusy(true);
    try {
      setState(mine.includes(optionId) ? await togetherApi.unvote(board.boardId, w.id, optionId) : await togetherApi.vote(board.boardId, w.id, optionId));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const hint = closed
    ? "締め切りました"
    : p.maxChoices > 1
      ? `${p.maxChoices} つまで選べます`
      : "1 つ選んでください";
  return (
    <div className="vote">
      <div className="live-head live-title">
        <Ico icon={TOOL_ICONS.vote} size={ICON.small} />
        <span className="vote-q">{p.question || "投票"}</span>
        {closed && <Ico icon={IconLock} size={14} label="締め切り" />}
      </div>
      <div className="vote-body w-live w-scroll">
        <ul className="vote-options" role={p.maxChoices > 1 ? "group" : "radiogroup"} aria-label={p.question || "投票"}>
          {p.options.map((o) => {
            const n = counts?.[o.id] ?? 0;
            const on = mine.includes(o.id);
            const names = state?.names?.[o.id];
            return (
              <li key={o.id}>
                <button
                  className={`vote-option${on ? " on" : ""}`}
                  role={p.maxChoices > 1 ? "checkbox" : "radio"}
                  aria-checked={on}
                  disabled={!board?.online || closed || !canVote || busy}
                  title={names?.length ? names.join("、") : undefined}
                  onClick={() => void toggle(o.id)}
                >
                  {counts && <span className="vote-fill" style={{ width: `${(n / max) * 100}%` }} aria-hidden />}
                  <span className="vote-mark">{on ? <Ico icon={IconCheck} size={14} /> : null}</span>
                  <span className="vote-label">{o.label || "(選択肢)"}</span>
                  {counts && <span className="vote-count">{n}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="vote-foot small muted">
          {hint}
          {state ? ` · ${state.voters} 人が投票` : ""}
          {counts && total > 0 && !p.anonymous ? " · 名前はカーソルを合わせると出ます" : ""}
          {!counts && state && (p.showResults === "after-close" ? " · 結果は締め切り後に出ます" : " · 投票すると結果が出ます")}
          {p.closesAt && !closed ? ` · 締め切り ${deadline(p.closesAt)}` : ""}
          {p.anonymous ? " · 無記名" : ""}
        </p>
        {board?.online && !canVote && !closed && <p className="small muted">{board.guest ? "このボードではゲストは投票できません" : "ログインすると投票できます"}</p>}
        {!board?.online && <p className="small muted">投票はサーバーに接続したボードで使えます</p>}
        {error && <p className="error small">{error}</p>}
      </div>
    </div>
  );
}
