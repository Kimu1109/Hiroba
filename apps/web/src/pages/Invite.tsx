import { useEffect, useState } from "react";
import { api, errorMessage } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps, navigate } from "../router.ts";
import { Brand } from "../components/Brand.tsx";

export function InvitePage({ token }: { token: string }) {
  const { user } = useAuth();
  const [info, setInfo] = useState<{ boardTitle: string; role: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const here = `/invite/${encodeURIComponent(token)}`;

  useEffect(() => {
    api.invite(token).then((r) => setInfo(r.invite), (e) => setError(errorMessage(e)));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    try {
      const { boardId } = await api.acceptInvite(token);
      navigate(`/b/${boardId}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1 className="brand-lg"><Brand large /></h1>
        {error ? (
          <>
            <p className="error">{error}</p>
            <a {...linkProps("/boards")}>ボード一覧へ</a>
          </>
        ) : !info ? (
          <p className="muted">読み込み中…</p>
        ) : (
          <>
            <p>
              ボード「<strong>{info.boardTitle}</strong>」に{info.role === "editor" ? "編集者" : info.role === "participant" ? "参加者" : "閲覧者"}として招待されています。
            </p>
            {user ? (
              <button className="primary" onClick={accept} disabled={busy}>
                参加する
              </button>
            ) : (
              <>
                <a className="button primary" {...linkProps(`/login?next=${encodeURIComponent(here)}`)}>ログインして参加</a>
                <a className="small" {...linkProps(`/signup?next=${encodeURIComponent(here)}`)}>アカウントを作成して参加</a>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
