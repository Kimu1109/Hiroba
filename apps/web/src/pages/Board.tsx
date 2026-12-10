import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { BoardView } from "../BoardView.tsx";
import { linkProps } from "../router.ts";

export function BoardPage({ id }: { id: string }) {
  const { user } = useAuth();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [generation, setGeneration] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await api.board(id);
      setBoard(r.board);
      setError(null);
      return r.board;
    } catch (e) {
      setBoard(null);
      setError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) });
      return null;
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, user?.id]);

  // the server closed the board (role changed, removed, made private ...): re-check and reopen
  const onAccessLost = useCallback(async () => {
    const b = await load();
    if (b) setGeneration((g) => g + 1);
  }, [load]);

  if (error) {
    return (
      <main className="auth-page">
        <div className="card auth-card">
          <h1 className="brand-lg">Hiroba</h1>
          <p>{error.status === 404 ? "このボードは見つからないか、アクセス権がありません。" : error.message}</p>
          {!user ? (
            <a className="button primary" {...linkProps(`/login?next=${encodeURIComponent(location.pathname)}`)}>ログイン</a>
          ) : (
            <a {...linkProps("/boards")}>ボード一覧へ</a>
          )}
        </div>
      </main>
    );
  }
  if (!board) return <main className="auth-page"><p className="muted">読み込み中…</p></main>;
  return <BoardView key={`${board.id}:${board.role}:${generation}`} board={board} user={user} onBoardChange={setBoard} onAccessLost={onAccessLost} />;
}

/** /bench?n=5000 — a generated local board for performance checks (no server). */
export function BenchPage() {
  const n = Number(new URLSearchParams(location.search).get("n") ?? 5000);
  const board: Board = { id: "bench", title: `bench ${n}`, visibility: "private", slug: null, ownerId: "bench", role: "owner", createdAt: "", updatedAt: "" };
  return <BoardView board={board} user={null} bench={n} onBoardChange={() => {}} onAccessLost={() => {}} />;
}
