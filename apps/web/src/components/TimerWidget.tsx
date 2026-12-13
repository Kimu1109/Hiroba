/**
 * Timer (M9, D65): a countdown or a stopwatch everyone sees the same.
 * The document holds only "started at (server time) + elapsed before", so it
 * changes on start / pause / reset, never every second, and reaching zero
 * writes nothing (nobody's device has to be open for it to stop).
 */
import { useEffect, useRef, useState } from "react";
import { IconPlayerPause, IconPlayerPlay, IconPlus, IconRefresh, IconVolume, IconVolumeOff } from "@tabler/icons-react";
import { formatDuration, type WidgetData } from "@hiroba/shared";
import { useBoard } from "../board-context.tsx";
import { useStore } from "../richtext.tsx";
import { serverNow, syncClock } from "../server-clock.ts";
import { ICON, Ico, TOOL_ICONS } from "../icons.tsx";

export interface TimerProps {
  mode: "countdown" | "stopwatch";
  durationMs: number;
  state: "idle" | "running" | "paused";
  startedAt?: number;
  elapsedMs: number;
}

const PRESETS = [1, 3, 5, 10, 15, 30];
const SOUND_KEY = "hiroba:timer-sound";

export function elapsedOf(p: TimerProps, now = serverNow()) {
  return p.elapsedMs + (p.state === "running" && p.startedAt ? Math.max(0, now - p.startedAt) : 0);
}

/** A short chime, only on devices where the viewer turned sound on. */
function chime() {
  try {
    const ctx = new AudioContext();
    [0, 0.25, 0.5].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.2, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.22);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    /* no audio */
  }
}

export function TimerWidget({ w }: { w: WidgetData }) {
  const board = useBoard();
  const store = useStore();
  const p = w.props as unknown as TimerProps;
  const me = board?.user?.id ?? board?.guest?.id ?? "";
  const canChange = !!store && !!board?.canEdit && !w.locked && (board.role !== "guest" || board.guestPolicy.canEditOthers || w.createdBy === me);
  const [, tick] = useState(0);
  const [sound, setSound] = useState(() => localStorage.getItem(SOUND_KEY) === "1");
  const wasLeft = useRef<number | null>(null);

  useEffect(() => void syncClock(), []);
  useEffect(() => {
    if (p.state !== "running") return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [p.state]);

  const elapsed = elapsedOf(p);
  const countdown = p.mode === "countdown";
  const left = countdown ? Math.max(0, p.durationMs - elapsed) : 0;
  const finished = countdown && p.state === "running" && left <= 0;
  const shown = countdown ? Math.ceil(left / 1000) * 1000 : elapsed;
  const frac = countdown ? left / p.durationMs : (elapsed % 60_000) / 60_000;

  // the chime when this device sees the countdown reach zero
  useEffect(() => {
    if (countdown && p.state === "running" && wasLeft.current !== null && wasLeft.current > 0 && left <= 0 && sound) chime();
    wasLeft.current = p.state === "running" ? left : null;
  });

  const set = (patch: Partial<TimerProps>) => {
    if (!store) return;
    const next: Record<string, unknown> = { ...p, ...patch };
    if (next.startedAt === undefined) delete next.startedAt;
    store.update(w.id, { props: next });
  };
  // after the end, start begins again from the full time in one write (D73)
  const start = async () => {
    await syncClock();
    set({ state: "running", startedAt: Math.round(serverNow()), elapsedMs: p.state === "paused" && !finished ? p.elapsedMs : 0 });
  };
  const pause = () => set({ state: "paused", elapsedMs: Math.round(elapsed), startedAt: undefined });
  const reset = () => set({ state: "idle", elapsedMs: 0, startedAt: undefined });

  const R = 54;
  const C = 2 * Math.PI * R;
  return (
    <div className={`timer-w${finished ? " finished" : ""}${countdown && p.state === "running" && left <= p.durationMs * 0.1 && !finished ? " soon" : ""}`}>
      <div className="live-head live-title">
        <Ico icon={TOOL_ICONS.timer} size={ICON.small} />
        {countdown ? "タイマー" : "ストップウォッチ"}
        <button
          className="timer-sound w-live"
          aria-pressed={sound}
          aria-label={sound ? "この端末で音を鳴らさない" : "この端末で音を鳴らす"}
          title={sound ? "この端末で音を鳴らす: オン" : "この端末で音を鳴らす: オフ"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            localStorage.setItem(SOUND_KEY, sound ? "0" : "1");
            setSound(!sound);
            if (!sound) chime(); // also unlocks audio in browsers that need a gesture
          }}
        >
          <Ico icon={sound ? IconVolume : IconVolumeOff} size={16} />
        </button>
      </div>
      <div className="timer-face">
        <svg viewBox="0 0 120 120" className="timer-ring" aria-hidden>
          <circle cx="60" cy="60" r={R} className="track" />
          <circle cx="60" cy="60" r={R} className="fill" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 60 60)" />
        </svg>
        <div className="timer-digits" role="timer" aria-live="off" aria-label={finished ? "時間になりました" : formatDuration(shown)}>
          {formatDuration(shown)}
        </div>
        {finished && <div className="timer-done">終了</div>}
      </div>
      {canChange && (
        <div className="timer-controls w-live">
          {p.state === "running" && !finished ? (
            <button className="primary" onClick={pause} aria-label="一時停止">
              <Ico icon={IconPlayerPause} size={16} /> 停止
            </button>
          ) : (
            <button className="primary" onClick={() => void start()} aria-label={finished ? "もう一度" : p.state === "paused" ? "再開" : "開始"}>
              <Ico icon={IconPlayerPlay} size={16} /> {finished ? "もう一度" : p.state === "paused" ? "再開" : "開始"}
            </button>
          )}
          {p.state !== "idle" && (
            <button onClick={reset} aria-label="リセット" title="リセット">
              <Ico icon={IconRefresh} size={16} />
            </button>
          )}
          {countdown && (
            <button onClick={() => set({ durationMs: Math.min(24 * 3600_000, p.durationMs + 60_000) })} aria-label="1 分足す" title="1 分足す">
              <Ico icon={IconPlus} size={16} />1分
            </button>
          )}
        </div>
      )}
      {canChange && countdown && p.state === "idle" && (
        <div className="timer-presets w-live">
          {PRESETS.map((m) => (
            <button key={m} className={p.durationMs === m * 60_000 ? "on" : ""} onClick={() => set({ durationMs: m * 60_000 })}>
              {m}分
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
