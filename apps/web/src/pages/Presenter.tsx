/** /b/<id>/presenter: the presenter's own window (notes, next slide, timer, controls). */
import { useEffect, useMemo, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight, IconPlayerStop, IconRefresh } from "@tabler/icons-react";
import { errorMessage, notesApi } from "../api.ts";
import { presentChannel, type PresentMessage } from "../present-channel.ts";
import { Ico } from "../icons.tsx";

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function PresenterPage({ boardId }: { boardId: string }) {
  const channel = useMemo(() => presentChannel(boardId), [boardId]);
  const [state, setState] = useState<{ index: number; slides: { id: string; title: string }[] } | null>(null);
  const [ended, setEnded] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [start, setStart] = useState(() => Date.now());
  const [, tick] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    document.title = "発表者画面";
    notesApi.list(boardId).then((r) => setNotes(r.notes), (e) => setError(errorMessage(e)));
    const onMsg = (e: MessageEvent<PresentMessage>) => {
      const m = e.data;
      if (m.type === "state") {
        setState({ index: m.index, slides: m.slides });
        setEnded(false);
        if (!started.current) {
          started.current = true;
          setStart(Date.now()); // the timer starts with the first slide
        }
      } else if (m.type === "ended") setEnded(true);
    };
    channel.addEventListener("message", onMsg);
    channel.postMessage({ type: "hello" } satisfies PresentMessage);
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      channel.removeEventListener("message", onMsg);
      clearInterval(t);
      channel.close();
    };
  }, [boardId, channel]);

  const go = (index: number) => state && channel.postMessage({ type: "go", index: Math.max(0, Math.min(state.slides.length - 1, index)) } satisfies PresentMessage);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!state) return;
      if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key)) go(state.index + 1);
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key)) go(state.index - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const cur = state?.slides[state.index];
  const next = state?.slides[state.index + 1];
  return (
    <main className="presenter-page">
      <header className="presenter-head">
        <strong>発表者画面</strong>
        <span className="presenter-clock" aria-label="経過時間">
          {clock(Date.now() - start)}
        </span>
        <button onClick={() => setStart(Date.now())} title="タイマーを 0 に戻す" aria-label="タイマーを 0 に戻す">
          <Ico icon={IconRefresh} />
        </button>
        <span className="spacer" />
        {state && (
          <span className="presenter-pos">
            {state.index + 1} / {state.slides.length}
          </span>
        )}
      </header>
      {error && <p className="error">{error}</p>}
      {!state || ended ? (
        <p className="muted presenter-wait">{ended ? "プレゼンは終わりました。" : "ボードの画面で「プレゼン」を始めると、ここにメモが表示されます。"}</p>
      ) : (
        <div className="presenter-body">
          <section className="presenter-now">
            <h1>{cur?.title || "無題"}</h1>
            <div className="presenter-notes" aria-label="発表者メモ">
              {(cur && notes[cur.id]) || <span className="muted">このスライドのメモはありません。</span>}
            </div>
          </section>
          <aside className="presenter-next">
            <h2>次</h2>
            {next ? (
              <>
                <strong>{next.title || "無題"}</strong>
                <p className="muted">{notes[next.id]?.slice(0, 200)}</p>
              </>
            ) : (
              <p className="muted">最後のスライドです</p>
            )}
          </aside>
        </div>
      )}
      <footer className="presenter-controls">
        <button onClick={() => state && go(state.index - 1)} disabled={!state || state.index === 0} aria-label="前のスライド">
          <Ico icon={IconChevronLeft} /> 前へ
        </button>
        <button className="primary" onClick={() => state && go(state.index + 1)} disabled={!state || state.index >= state.slides.length - 1} aria-label="次のスライド">
          次へ <Ico icon={IconChevronRight} />
        </button>
        <button onClick={() => channel.postMessage({ type: "exit" } satisfies PresentMessage)} disabled={!state || ended}>
          <Ico icon={IconPlayerStop} /> 終わる
        </button>
      </footer>
    </main>
  );
}
