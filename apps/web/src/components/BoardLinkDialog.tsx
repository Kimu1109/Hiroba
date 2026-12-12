/** Pick another board (and optionally one of its frames) for a button to open (M7, D53). */
import { useEffect, useMemo, useState } from "react";
import { parseBoardUrl } from "@hiroba/shared";
import { IconLayoutBoard, IconX } from "@tabler/icons-react";
import { api, errorMessage, type Board } from "../api.ts";
import { BASE } from "../base.ts";
import type { OpenBoard } from "../board-links.ts";
import { Ico } from "../icons.tsx";

export function BoardLinkDialog({ selfId, current, onPick, onClose }: { selfId: string; current?: OpenBoard; onPick(a: OpenBoard): void; onClose(): void }) {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(current?.boardId ?? null);
  const [target, setTarget] = useState<{ title: string; frames: { id: string; title: string }[] } | null>(null);
  const [widgetId, setWidgetId] = useState<string>(current?.widgetId ?? "");
  const [error, setError] = useState("");

  useEffect(() => {
    api.boards().then((r) => setBoards(r.boards), () => setBoards([]));
  }, []);

  // a pasted board URL ("…/b/<id>#w=<frame>" or a public page "…/s/<name>") picks that board
  useEffect(() => {
    const link = parseBoardUrl(query, BASE);
    if (!link) return;
    setError("");
    if (link.boardId) {
      setPicked(link.boardId);
      setWidgetId(link.widgetId ?? "");
    } else if (link.slug) {
      api.publicBoard(link.slug).then(
        (r) => {
          setPicked(r.board.id);
          setWidgetId(link.widgetId ?? "");
        },
        () => setError("その公開ページは見つかりません"),
      );
    }
  }, [query]);

  useEffect(() => {
    setTarget(null);
    if (!picked) return;
    setError("");
    let live = true;
    api.boardFrames(picked).then(
      (r) => live && setTarget({ title: r.board.title, frames: r.frames }),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [picked]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const isUrl = !!parseBoardUrl(query, BASE);
    return (boards ?? []).filter((b) => b.id !== selfId && (isUrl || !q || b.title.toLowerCase().includes(q))).slice(0, 50);
  }, [boards, query, selfId]);

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog board-link" role="dialog" aria-modal="true" aria-label="別のボードへのリンク">
        <div className="row-between">
          <strong>別のボードへのリンク</strong>
          <button className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ボードを検索、またはボードの URL を貼り付け" aria-label="ボードを検索" />
        <ul className="board-link-list" role="listbox" aria-label="ボード">
          {boards === null && <li className="muted small">読み込み中…</li>}
          {boards !== null && list.length === 0 && <li className="muted small">ボードがありません。ボードの URL を貼り付けても選べます。</li>}
          {list.map((b) => (
            <li key={b.id}>
              <button
                role="option"
                aria-selected={picked === b.id}
                className={picked === b.id ? "on" : ""}
                onClick={() => {
                  setPicked(b.id);
                  setWidgetId("");
                }}
              >
                <Ico icon={IconLayoutBoard} size={16} />
                {b.title || "無題のボード"}
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="error small">{error}</p>}
        {target && (
          <fieldset className="board-link-target">
            <legend>「{target.title || "無題のボード"}」のどこを開くか</legend>
            <label className="row">
              <input type="radio" name="link-at" checked={!widgetId} onChange={() => setWidgetId("")} />
              ボードの最初の表示
            </label>
            {target.frames.map((f) => (
              <label key={f.id} className="row">
                <input type="radio" name="link-at" checked={widgetId === f.id} onChange={() => setWidgetId(f.id)} />
                フレーム「{f.title || "無題"}」
              </label>
            ))}
            {widgetId && !target.frames.some((f) => f.id === widgetId) && (
              <label className="row">
                <input type="radio" name="link-at" checked readOnly />
                URL で指定した部品
              </label>
            )}
          </fieldset>
        )}
        <div className="row-end">
          <button onClick={onClose}>やめる</button>
          <button className="primary" disabled={!picked || !target} onClick={() => picked && onPick({ kind: "openBoard", boardId: picked, ...(widgetId ? { widgetId } : {}) })}>
            このボードへのリンクにする
          </button>
        </div>
      </div>
    </div>
  );
}
