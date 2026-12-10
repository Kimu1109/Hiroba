import { useCallback, useEffect, useState } from "react";
import { boardApi, errorMessage, type Board, type Snapshot } from "../api.ts";
import { Ico } from "../icons.tsx";
import { IconX } from "@tabler/icons-react";

/** Board history: save the current state with a name, or (owner) go back to an earlier one. */
export function HistoryDialog({ board, onClose, onRestored }: { board: Board; onClose(): void; onRestored(msg: string): void }) {
  const [list, setList] = useState<Snapshot[] | null>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isOwner = board.role === "owner";

  const load = useCallback(async () => {
    try {
      setList((await boardApi.snapshots(board.id)).snapshots);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await boardApi.saveSnapshot(board.id, label.trim());
      setLabel("");
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (s: Snapshot) => {
    const when = new Date(s.createdAt).toLocaleString();
    if (!confirm(`ボードを「${s.label ?? "自動保存"} (${when})」の状態に戻しますか？\n今の状態も履歴に残るので、あとで戻せます。`)) return;
    setBusy(true);
    try {
      const r = await boardApi.restore(board.id, s.id);
      const { removed, replaced, added } = r.restored;
      onRestored(`${when} の状態に戻しました (追加 ${added} / 変更 ${replaced} / 削除 ${removed})`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="履歴">
        <div className="row-between">
          <h2>履歴</h2>
          <button className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        <p className="small muted">編集中は 10 分ごとに自動で保存されます。名前を付けて今の状態を残すこともできます。</p>
        <form className="copy-row" onSubmit={save}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="名前 (例: レビュー前)" maxLength={100} required aria-label="名前" />
          <button disabled={busy || !label.trim()}>今の状態を保存</button>
        </form>
        {error && <p className="error">{error}</p>}
        {list === null ? (
          <p className="muted">読み込み中…</p>
        ) : list.length === 0 ? (
          <p className="muted">まだ履歴はありません。</p>
        ) : (
          <ul className="list">
            {list.map((s) => (
              <li key={s.id}>
                <span>
                  <strong>{s.label ?? "自動保存"}</strong>
                  <span className="muted small">
                    {" "}
                    {new Date(s.createdAt).toLocaleString()} · {s.widgetCount} 個{s.author ? ` · ${s.author}` : ""}
                  </span>
                </span>
                {isOwner && (
                  <button onClick={() => restore(s)} disabled={busy}>
                    この時点に戻す
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!isOwner && <p className="small muted">過去の状態に戻せるのはオーナーだけです。</p>}
      </div>
    </div>
  );
}
