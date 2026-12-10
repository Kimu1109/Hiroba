import { useState } from "react";
import { api } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";
import { IconLayoutGrid, IconLogout } from "@tabler/icons-react";

export function UserMenu() {
  const { user, setUser } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="user-menu">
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
    </div>
  );
}
