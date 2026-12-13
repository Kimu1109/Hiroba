/**
 * M10 pages:
 *   /settings               the screen's colours (D72) and how notifications are mailed (D68)
 *   /verify-email/<token>   confirming one's address from the mail
 *   /unsubscribe/<token>    stopping mail from a link in a mail (no login)
 *   /forgot                 "forgot my password": a reset link by mail
 */
import { useEffect, useState } from "react";
import { IconArrowLeft } from "@tabler/icons-react";
import { errorMessage, settingsApi, type MySettings, type ThemePref } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps } from "../router.ts";
import { Brand } from "../components/Brand.tsx";
import { Ico } from "../icons.tsx";
import { setThemePref, useTheme } from "../theme.ts";

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "system", label: "端末の設定に合わせる" },
  { id: "light", label: "ライト" },
  { id: "dark", label: "ダーク" },
];

/** The screen's colours: for everyone, kept in the account when logged in. */
export function ThemeChoice({ save }: { save: boolean }) {
  const { pref } = useTheme();
  return (
    <div className="row" role="radiogroup" aria-label="画面の色">
      {THEMES.map((t) => (
        <button key={t.id} role="radio" aria-checked={pref === t.id} className={pref === t.id ? "on" : ""} onClick={() => setThemePref(t.id, save)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const { user, refresh } = useAuth();
  const [s, setS] = useState<MySettings | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!user) return;
    settingsApi.get().then(
      (r) => {
        setS(r);
        // the device's time zone, for the daily digest's hour
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz && tz !== r.tz) void settingsApi.put({ tz }).then(() => setS((p) => (p ? { ...p, tz } : p)), () => {});
      },
      (e) => setError(errorMessage(e)),
    );
  }, [user]);
  const change = async (patch: Parameters<typeof settingsApi.put>[0]) => {
    setError("");
    setNote("");
    try {
      await settingsApi.put(patch);
      setS((p) => (p ? { ...p, ...(patch as Partial<MySettings>) } : p));
      setNote("保存しました");
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (!user) return null;
  return (
    <main className="settings-page">
      <div className="row">
        <a className="button" {...linkProps("/boards")}>
          <Ico icon={IconArrowLeft} />
          ボード一覧
        </a>
        <h1 style={{ fontSize: 20, margin: 0 }}>設定</h1>
      </div>
      <section aria-labelledby="h-theme">
        <h2 id="h-theme">画面の色</h2>
        <ThemeChoice save />
        <p className="muted small" style={{ margin: 0 }}>
          付箋や図形の色は変わりません。背景の色を決めていないボードの地が暗くなります。
        </p>
      </section>
      <section aria-labelledby="h-mail">
        <h2 id="h-mail">通知メール</h2>
        {!s ? (
          <p className="muted">読み込み中…</p>
        ) : !s.mailEnabled ? (
          <p className="muted">このサーバーではメールを送れません (管理者が SMTP を設定すると使えます)。通知はベルでお知らせします。</p>
        ) : (
          <>
            <p style={{ margin: 0 }}>
              メンション・返信・チェックリストの担当を、ベルに加えて <strong>{s.email}</strong> にお知らせします。
            </p>
            {s.emailVerified ? (
              <p className="ok-text" style={{ margin: 0 }}>このアドレスは確認済みです。</p>
            ) : (
              <div className="row">
                <span>メールを受け取るには、アドレスの確認が必要です。</span>
                <button
                  onClick={async () => {
                    setError("");
                    try {
                      await settingsApi.sendVerify();
                      setNote(`${s.email} に確認のメールを送りました。メールのリンクを開いてください。`);
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  }}
                >
                  確認のメールを送る
                </button>
              </div>
            )}
            <fieldset style={{ border: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              <legend className="muted small">受け取り方</legend>
              <label className="radio">
                <input type="radio" name="notify" checked={s.notifyEmail === "instant"} onChange={() => change({ notifyEmail: "instant" })} />
                <span>
                  すぐ<br />
                  <span className="muted small">5 分たってもベルで見ていない通知を送ります。同じボードの通知は 10 分ごとにまとめます。</span>
                </span>
              </label>
              <label className="radio">
                <input type="radio" name="notify" checked={s.notifyEmail === "digest"} onChange={() => change({ notifyEmail: "digest" })} />
                <span>
                  1 日 1 回まとめて{" "}
                  <select value={s.digestHour} aria-label="まとめて送る時刻" onChange={(e) => change({ digestHour: Number(e.target.value), notifyEmail: "digest" })}>
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>
                        {h} 時
                      </option>
                    ))}
                  </select>
                  <br />
                  <span className="muted small">時刻は {s.tz} の時刻です。</span>
                </span>
              </label>
              <label className="radio">
                <input type="radio" name="notify" checked={s.notifyEmail === "off"} onChange={() => change({ notifyEmail: "off" })} />
                <span>送らない (ベルだけ)</span>
              </label>
            </fieldset>
            <label className="radio">
              <input type="checkbox" checked={s.notifyExcerpt} onChange={(e) => change({ notifyExcerpt: e.target.checked })} />
              <span>
                メールに書かれた文字 (コメントの抜粋など) を入れる
                <br />
                <span className="muted small">入れると、非公開のボードの文字もメールのサーバーを通ります。</span>
              </span>
            </label>
            {s.mutedBoards.length > 0 && (
              <div>
                <p className="muted small" style={{ margin: "4px 0" }}>メールを止めているボード</p>
                <ul className="list">
                  {s.mutedBoards.map((b) => (
                    <li key={b.id}>
                      {b.title}
                      <button onClick={() => change({ unmute: [b.id] }).then(() => setS((p) => (p ? { ...p, mutedBoards: p.mutedBoards.filter((m) => m.id !== b.id) } : p)))}>再開する</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        {note && <p className="ok-text" role="status">{note}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <button className="ghost" style={{ alignSelf: "flex-start" }} onClick={() => void refresh()}>
        最新の状態にする
      </button>
    </main>
  );
}

export function VerifyEmailPage({ token }: { token: string }) {
  const { refresh } = useAuth();
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    settingsApi.verify(token).then(
      (r) => {
        setState({ ok: true, text: `${r.email} を確認しました。通知をメールでも受け取れます。` });
        void refresh();
      },
      (e) => setState({ ok: false, text: errorMessage(e) }),
    );
  }, [token, refresh]);
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1 className="brand-lg"><Brand large /></h1>
        <p className={state?.ok ? "ok-text" : state ? "error" : "muted"}>{state?.text ?? "確認しています…"}</p>
        <a {...linkProps("/settings")}>設定へ</a>
      </div>
    </main>
  );
}

export function UnsubscribePage({ token }: { token: string }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof settingsApi.unsubscribeInfo>> | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"board" | "all" | null>(null);
  useEffect(() => {
    settingsApi.unsubscribeInfo(token).then(setInfo, (e) => setError(errorMessage(e)));
  }, [token]);
  const stop = async (scope: "board" | "all") => {
    try {
      setDone((await settingsApi.unsubscribe(token, scope)).scope);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1 className="brand-lg"><Brand large /></h1>
        <h2 style={{ fontSize: 18, margin: 0 }}>通知メールを止める</h2>
        {error ? (
          <p className="error" role="alert">{error}</p>
        ) : !info ? (
          <p className="muted">読み込み中…</p>
        ) : done ? (
          <>
            <p className="ok-text" role="status">{done === "board" ? `「${info.board?.title}」の通知メールを止めました。` : "通知メールをすべて止めました。"}</p>
            <p className="muted small">ベルの通知はこれまでどおり届きます。設定からいつでも再開できます。</p>
          </>
        ) : (
          <>
            <p className="muted">{info.email} あての通知メールを止めます。</p>
            {info.board && !info.board.muted && (
              <button className="primary" onClick={() => stop("board")}>
                「{info.board.title}」の通知メールを止める
              </button>
            )}
            {info.board?.muted && <p className="muted small">「{info.board.title}」の通知メールはもう止まっています。</p>}
            {!info.allOff ? <button onClick={() => stop("all")}>通知メールをすべて止める</button> : <p className="muted small">通知メールはすべて止まっています。</p>}
          </>
        )}
        <a {...linkProps("/settings")}>設定へ</a>
      </div>
    </main>
  );
}

export function ForgotPage() {
  const { config } = useAuth();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="auth-page">
      <form
        className="card auth-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await settingsApi.forgot(email);
            setSent(true);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1 className="brand-lg"><Brand large /></h1>
        <p className="muted">パスワードの再設定</p>
        {!config?.mail ? (
          <p>このサーバーではメールを送れません。管理者に再設定のリンクを発行してもらってください。</p>
        ) : sent ? (
          <p role="status">
            {email} が確認済みのアドレスとして登録されていれば、再設定のリンクを送りました (1 時間有効)。届かないときは管理者に相談してください。
          </p>
        ) : (
          <>
            <label>
              メールアドレス
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </label>
            <p className="muted small" style={{ margin: 0 }}>確認済みのアドレスにだけ送ります。</p>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              再設定のリンクを送る
            </button>
          </>
        )}
        <a className="small" {...linkProps("/login")}>
          ログインへ戻る
        </a>
      </form>
    </main>
  );
}
