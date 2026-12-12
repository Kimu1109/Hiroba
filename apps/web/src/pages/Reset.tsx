import { useEffect, useState } from "react";
import { accountApi, errorMessage } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps, navigate } from "../router.ts";
import { Brand } from "../components/Brand.tsx";

/** /reset/<token>: set a password (reset, or a new account made by an admin). */
export function ResetPage({ token }: { token: string }) {
  const { refresh } = useAuth();
  const [email, setEmail] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    accountApi.resetInfo(token).then(
      (r) => setEmail(r.email),
      () => setInvalid(true),
    );
  }, [token]);
  return (
    <main className="auth-page">
      <form
        className="card auth-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await accountApi.reset(token, password);
            await refresh();
            navigate("/boards", { replace: true });
          } catch (err) {
            setError(errorMessage(err));
            setBusy(false);
          }
        }}
      >
        <h1 className="brand-lg"><Brand large /></h1>
        {invalid ? (
          <>
            <p>このリンクは無効か、期限が切れています。管理者に新しいリンクをもらってください。</p>
            <a {...linkProps("/login")}>ログインへ</a>
          </>
        ) : email === null ? (
          <p className="muted">読み込み中…</p>
        ) : (
          <>
            <p className="muted">{email} のパスワードを決めてください。</p>
            <label>
              新しいパスワード <span className="muted">(8文字以上)</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" />
            </label>
            {error && <p className="error">{error}</p>}
            <button className="primary" disabled={busy}>
              設定してログイン
            </button>
          </>
        )}
      </form>
    </main>
  );
}
