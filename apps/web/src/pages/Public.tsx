import { useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { BoardView } from "../BoardView.tsx";
import { linkProps } from "../router.ts";

/** A public page: /s/<slug>, or the instance's top page at "/". */
export function PublicPage({ slug }: { slug: string }) {
  const { user } = useAuth();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);

  useEffect(() => {
    api.publicBoard(slug).then(
      (r) => setBoard(r.board),
      (e) => setError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) }),
    );
  }, [slug, user?.id]);

  if (error)
    return (
      <main className="auth-page">
        <div className="card auth-card">
          <h1 className="brand-lg">Hiroba</h1>
          <p>{error.status === 404 ? "このページは見つからないか、公開されていません。" : error.message}</p>
          <a {...linkProps(user ? "/boards" : "/login")}>{user ? "ボード一覧へ" : "ログイン"}</a>
        </div>
      </main>
    );
  if (!board)
    return (
      <main className="auth-page">
        <p className="muted">読み込み中…</p>
      </main>
    );
  return <BoardView board={board} user={user} publicMode onBoardChange={setBoard} onAccessLost={() => location.reload()} />;
}
