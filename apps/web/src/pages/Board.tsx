import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { BoardView } from "../BoardView.tsx";
import { useGuest } from "../guest.ts";
import { linkProps } from "../router.ts";
import { appPath } from "../base.ts";
import { Brand } from "../components/Brand.tsx";

export function BoardPage({ id }: { id: string }) {
  const { user } = useAuth();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [generation, setGeneration] = useState(0);
  const { guest, ready, setGuest } = useGuest(board, user);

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
          <h1 className="brand-lg"><Brand large /></h1>
          <p>{error.status === 404 ? "このボードは見つからないか、アクセス権がありません。" : error.message}</p>
          {!user ? (
            <a className="button primary" {...linkProps(`/login?next=${encodeURIComponent(appPath())}`)}>ログイン</a>
          ) : (
            <a {...linkProps("/boards")}>ボード一覧へ</a>
          )}
        </div>
      </main>
    );
  }
  if (!board) return <main className="auth-page"><p className="muted">読み込み中…</p></main>;
  if (!ready) return <main className="auth-page"><p className="muted">読み込み中…</p></main>;
  return (
    <BoardView
      key={`${board.id}:${board.role}:${guest?.id ?? ""}:${generation}`}
      board={board}
      user={user}
      guest={guest}
      onGuestChange={(g) => {
        setGuest(g);
        setGeneration((n) => n + 1); // reconnect so others see the new name
      }}
      onBoardChange={setBoard}
      onAccessLost={onAccessLost}
    />
  );
}

/** /bench?n=5000 — a generated local board for performance checks (no server). */
export function BenchPage() {
  const n = Number(new URLSearchParams(location.search).get("n") ?? 5000);
  const board: Board = { id: "bench", title: `bench ${n}`, visibility: "private", slug: null, guestPolicy: { canEdit: false, canChat: false, canUploadImage: false, canSetDisplayName: false, editableFrameIds: [], canEditOthers: false, canVote: false, canReact: false, canReply: false }, publishMode: "live", publishedAt: null, publishedView: false, ownerId: "bench", role: "owner", replyPolicy: { enabled: false, hideInPublic: false, visitorsAsParticipants: false }, member: true, createdAt: "", updatedAt: "" };
  return <BoardView board={board} user={null} bench={n} onBoardChange={() => {}} onAccessLost={() => {}} />;
}
