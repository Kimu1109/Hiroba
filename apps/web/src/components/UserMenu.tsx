import { useEffect, useState } from "react";
import { IconKey, IconLayoutGrid, IconLogout, IconSettings, IconX, IconAdjustments } from "@tabler/icons-react";
import { accountApi, api, errorMessage } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";
import { NotificationsBell } from "./Notifications.tsx";

export function UserMenu() {
  const { user, setUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="user-menu">
      <NotificationsBell />
      <button className="avatar" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title={user.email}>
        {user.displayName.slice(0, 1).toUpperCase()}
      </button>
      {open && (
        <div className="menu" role="menu" onMouseLeave={() => setOpen(false)}>
          <div className="menu-head">
            <strong>{user.displayName}</strong>
            <span className="muted small">{user.email}</span>
          </div>
          <button role="menuitem" onClick={() => navigate("/boards")}>
            <Ico icon={IconLayoutGrid} />
            ボード一覧
          </button>
          <button role="menuitem" onClick={() => navigate("/settings")}>
            <Ico icon={IconAdjustments} />
            設定 (通知メール・画面の色)
          </button>
          {user.isAdmin && (
            <button role="menuitem" onClick={() => navigate("/admin")}>
              <Ico icon={IconSettings} />
              管理画面
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setPwOpen(true);
            }}
          >
            <Ico icon={IconKey} />
            パスワードを変更
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              await api.logout().catch(() => {});
              setUser(null);
              navigate("/login", { replace: true });
            }}
          >
            <Ico icon={IconLogout} />
            ログアウト
          </button>
        </div>
      )}
      {pwOpen && <PasswordDialog onClose={() => setPwOpen(false)} />}
    </div>
  );
}

function PasswordDialog({ onClose }: { onClose(): void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  // SSO-only accounts have no password yet: they set a first one
  const [hasPassword, setHasPassword] = useState(true);
  useEffect(() => {
    accountApi.passwordState().then((r) => setHasPassword(r.hasPassword), () => {});
  }, []);
  const title = hasPassword ? "パスワードを変更" : "パスワードを設定";
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          try {
            await accountApi.changePassword(current, next);
            setDone(true);
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <div className="row-between">
          <h2>{title}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        {done ? (
          <p>変更しました。ほかの端末ではログアウトされました。</p>
        ) : (
          <>
            {hasPassword ? (
              <label className="field">
                今のパスワード
                <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" />
              </label>
            ) : (
              <p className="small muted">シングルサインオンでログインしています。パスワードを設定すると、メールアドレスとパスワードでもログインできます。</p>
            )}
            <label className="field">
              新しいパスワード (8文字以上)
              <input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} autoComplete="new-password" />
            </label>
            {error && <p className="error">{error}</p>}
            <button className="primary">{hasPassword ? "変更する" : "設定する"}</button>
          </>
        )}
      </form>
    </div>
  );
}
