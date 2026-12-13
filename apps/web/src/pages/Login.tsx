import { useState } from "react";
import { api, errorMessage } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps, navigate } from "../router.ts";
import { Ico } from "../icons.tsx";
import { IconKey } from "@tabler/icons-react";
import { appUrl } from "../base.ts";
import { Brand } from "../components/Brand.tsx";

const SSO_ERRORS: Record<string, string> = {
  cancelled: "ログインが取り消されました",
  email_unverified: "同じメールアドレスのアカウントがありますが、ログイン先でメールアドレスが確認されていないため、つなげられませんでした",
  signup_disabled: "このサーバーにアカウントがありません。管理者に作成してもらってください",
  disabled: "このアカウントは無効になっています",
  no_email: "ログイン先からメールアドレスを受け取れませんでした",
  expired: "時間がたちすぎました。もう一度ログインしてください",
  state_mismatch: "ログインの途中で情報が合わなくなりました。もう一度ログインしてください",
  provider_unreachable: "ログイン先に接続できませんでした",
};

/** Login and signup. `next` is where to go afterwards (e.g. an invite link). */
export function LoginPage({ mode }: { mode: "login" | "signup" }) {
  const { config, setUser, refresh } = useAuth();
  const next = new URLSearchParams(location.search).get("next");
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/boards";
  // coming from an invite link: the invite also allows signing up when signup is closed
  const invite = next?.match(/^\/invite\/([^/?#]+)$/)?.[1];
  const canSignup = !!config?.allowSignup || !!invite;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = !!config?.needsSetup;
  const signup = mode === "signup" || setup;
  const q = next ? `?next=${encodeURIComponent(next)}` : "";
  const ssoError = new URLSearchParams(location.search).get("sso_error");
  const sso = config?.sso;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = signup
        ? await api.signup({ email, password, displayName: name, ...(invite ? { invite: decodeURIComponent(invite) } : {}) })
        : await api.login({ email, password });
      setUser(r.user);
      await refresh();
      navigate(target, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <h1 className="brand-lg"><Brand large /></h1>
        {setup ? (
          <p className="muted">ようこそ。最初に管理者アカウントを作成してください。</p>
        ) : (
          <p className="muted">{signup ? "アカウントを作成" : "ログイン"}</p>
        )}
        {signup && (
          <label>
            表示名
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} autoComplete="nickname" />
          </label>
        )}
        <label>
          メールアドレス
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label>
          パスワード{signup && <span className="muted"> (8文字以上)</span>}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={signup ? 8 : 1}
            autoComplete={signup ? "new-password" : "current-password"}
          />
        </label>
        {(error || ssoError) && (
          <p className="error" role="alert">
            {error || SSO_ERRORS[ssoError!] || "シングルサインオンに失敗しました。もう一度試してください"}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "…" : signup ? "作成してはじめる" : "ログイン"}
        </button>
        {!signup && config?.mail && (
          <a className="small" {...linkProps("/forgot")}>パスワードを忘れた</a>
        )}
        {sso && !setup && (
          <>
            <div className="or">または</div>
            <a className="button sso-btn" href={appUrl(`/api/auth/oidc/start?next=${encodeURIComponent(target)}`)}>
              <Ico icon={IconKey} />
              {sso.name} でログイン
            </a>
          </>
        )}
        {!setup &&
          (signup ? (
            <a className="small" {...linkProps(`/login${q}`)}>アカウントをお持ちの方はログイン</a>
          ) : canSignup ? (
            <a className="small" {...linkProps(`/signup${q}`)}>アカウントを作成</a>
          ) : (
            !sso && <p className="small muted">アカウントは管理者に作成してもらってください。</p>
          ))}
      </form>
    </main>
  );
}
