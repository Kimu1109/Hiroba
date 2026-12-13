import { useEffect, useState } from "react";
import { api, errorMessage, repliesApi, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps, navigate } from "../router.ts";
import { UserMenu } from "../components/UserMenu.tsx";
import { NewBoardDialog } from "../components/NewBoardDialog.tsx";
import { Ico } from "../icons.tsx";
import { IconPlus, IconUpload } from "@tabler/icons-react";
import { Brand } from "../components/Brand.tsx";

const roleLabel = { owner: "オーナー", editor: "編集者", participant: "参加者", viewer: "閲覧者", guest: "ゲスト" } as const;
const visLabel = { private: "非公開", team: "チーム", link: "リンク共有", "public-view": "公開ページ", "public-edit": "公開・誰でも編集" } as const;

export function BoardsPage() {
  const { user } = useAuth();
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [picking, setPicking] = useState(false);

  const [unread, setUnread] = useState<Record<string, number>>({});
  useEffect(() => {
    api.boards().then((r) => setBoards(r.boards), (e) => setError(errorMessage(e)));
    // new replies by others on each board (M11, D77)
    repliesApi.unread().then((r) => setUnread(r.unread), () => {});
  }, []);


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
        <strong className="brand"><Brand /></strong>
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
            <button className="primary" onClick={() => setPicking(true)}>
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
                  {(unread[b.id] ?? 0) > 0 && <span className="board-card-new">新しい返信 {unread[b.id]}</span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      {picking && <NewBoardDialog onClose={() => setPicking(false)} />}
    </main>
  );
}
