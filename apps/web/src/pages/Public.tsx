import { useEffect, useState } from "react";
import { api, ApiError, errorMessage, type Board } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { BoardView } from "../BoardView.tsx";
import { useGuest } from "../guest.ts";
import { linkProps } from "../router.ts";
import { Brand } from "../components/Brand.tsx";

/** A public page: /s/<slug>, or the instance's top page at "/". */
export function PublicPage({ slug }: { slug: string }) {
  const { user } = useAuth();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [generation, setGeneration] = useState(0);
  const { guest, ready, setGuest } = useGuest(board, user);

  const load = () =>
    api.publicBoard(slug).then(
      (r) => {
        setBoard(r.board);
        setError(null);
        return true;
      },
      (e) => {
        setError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) });
        return false;
      },
    );
  useEffect(() => {
    void load();
  }, [slug, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error)
    return (
      <main className="auth-page">
        <div className="card auth-card">
          <h1 className="brand-lg"><Brand large /></h1>
          <p>{error.status === 404 ? "このページは見つからないか、公開されていません。" : error.message}</p>
          <a {...linkProps(user ? "/boards" : "/login")}>{user ? "ボード一覧へ" : "ログイン"}</a>
        </div>
      </main>
    );
  if (!board || !ready)
    return (
      <main className="auth-page">
        <p className="muted">読み込み中…</p>
      </main>
    );
  return (
    <BoardView
      key={`${guest?.id ?? ""}:${generation}`}
      board={board}
      user={user}
      guest={guest}
      onGuestChange={(g) => {
        setGuest(g);
        setGeneration((n) => n + 1);
      }}
      publicMode
      onBoardChange={setBoard}
      onAccessLost={async () => {
        // re-check access through the API (a reload could loop on a refused connection)
        if (await load()) setGeneration((n) => n + 1);
      }}
    />
  );
}
