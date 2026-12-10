import { useEffect, useState } from "react";
import { api, errorMessage, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps, navigate } from "../router.ts";
import { UserMenu } from "../components/UserMenu.tsx";
import { Ico } from "../icons.tsx";
import { IconPlus, IconUpload } from "@tabler/icons-react";

const roleLabel = { owner: "オーナー", editor: "編集者", viewer: "閲覧者", guest: "ゲスト" } as const;
const visLabel = { private: "非公開", team: "チーム", link: "リンク共有", "public-view": "公開ページ", "public-edit": "公開・誰でも編集" } as const;

export function BoardsPage() {
  const { user } = useAuth();
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    api.boards().then((r) => setBoards(r.boards), (e) => setError(errorMessage(e)));
  }, []);

  const create = async () => {
    setCreating(true);
    try {
      const { board } = await api.createBoard("無題のボード");
      navigate(`/b/${board.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setCreating(false);
    }
  };

  const onImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setError("");
    try {
      const r = await api.importBoard(file);
      if (r.skipped || r.imagesSkipped) alert(`読み込めなかったもの: ウィジェット ${r.skipped} 個、画像 ${r.imagesSkipped} 枚`);
      navigate(`/b/${r.board.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setImporting(false);
    }
  };

  return (
    <main className="page">
      <header className="page-header">
        <strong className="brand">Hiroba</strong>
        <span className="spacer" />
        {user && <UserMenu />}
      </header>
      <section className="page-body">
        <div className="row-between">
          <h1>ボード</h1>
          <span className="page-actions">
            <label className="button import-btn" title="書き出した .zip から新しいボードを作ります">
              <Ico icon={IconUpload} />
              {importing ? "読み込み中…" : "読み込む"}
              <input type="file" accept=".zip,application/zip" hidden disabled={importing} onChange={onImport} aria-label="ボードを読み込む" />
            </label>
            <button className="primary" onClick={create} disabled={creating}>
              <Ico icon={IconPlus} />
              新しいボード
            </button>
          </span>
        </div>
        {error && <p className="error">{error}</p>}
        {boards === null ? (
          <p className="muted">読み込み中…</p>
        ) : boards.length === 0 ? (
          <div className="empty">
            <p>まだボードがありません。</p>
            <p className="muted">「新しいボード」から作るか、招待リンクを開いて参加してください。</p>
          </div>
        ) : (
          <ul className="board-grid">
            {boards.map((b) => (
              <li key={b.id}>
                <a className="board-card" {...linkProps(`/b/${b.id}`)}>
                  <span className="board-card-title">{b.title}</span>
                  <span className="board-card-meta">
                    {roleLabel[b.role]} · {visLabel[b.visibility]} · {new Date(b.updatedAt).toLocaleDateString()}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
