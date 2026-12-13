/** The bell: comment mentions and replies (M6). Polls every 30 s and when the tab comes back. */
import { useCallback, useEffect, useState } from "react";
import { IconBell, IconListCheck, IconMessageCircle } from "@tabler/icons-react";
import { notificationsApi, type Notification } from "../api.ts";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? "たった今" : s < 3600 ? `${Math.floor(s / 60)} 分前` : s < 86400 ? `${Math.floor(s / 3600)} 時間前` : new Date(iso).toLocaleDateString();
};

export function NotificationsBell() {
  const [list, setList] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await notificationsApi.list();
      setList(r.notifications);
      setUnread(r.unread);
    } catch {
      /* offline or logged out: keep what we have */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    const onVis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVis);
    // comments on the open board change: our inbox may have too
    window.addEventListener("hiroba:comments", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("hiroba:comments", onVis);
    };
  }, [load]);

  const go = async (n: Notification) => {
    setOpen(false);
    if (!n.read) await notificationsApi.read([n.id]).catch(() => {});
    void load();
    // a checklist item: the checklist itself (threadId is its widget id)
    navigate(n.kind === "assigned" ? `/b/${n.boardId}#w=${n.threadId}` : `/b/${n.boardId}#c=${n.threadId}`);
  };

  return (
    <div className="notif">
      <button className={`notif-bell${open ? " on" : ""}`} onClick={() => (setOpen((o) => !o), void load())} aria-label={unread ? `通知 (未読 ${unread})` : "通知"} aria-expanded={open} title="通知">
        <Ico icon={IconBell} />
        {unread > 0 && <span className="unread">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="notif-menu" role="menu" aria-label="通知" onMouseLeave={() => setOpen(false)}>
          <div className="row-between">
            <strong>通知</strong>
            {unread > 0 && (
              <button className="small" onClick={async () => (await notificationsApi.read().catch(() => {}), void load())}>
                すべて既読にする
              </button>
            )}
          </div>
          {list.length === 0 ? (
            <p className="small muted">通知はありません。コメントで @ で呼ばれたり、発言したスレッドに返信があったり、チェックリストの担当になったりすると、ここに届きます。</p>
          ) : (
            <ul>
              {list.map((n) => (
                <li key={n.id}>
                  <button role="menuitem" className={n.read ? "" : "unread-item"} onClick={() => go(n)}>
                    <Ico icon={n.kind === "assigned" ? IconListCheck : IconMessageCircle} size={16} />
                    <span>
                      <span className="notif-what">
                        <strong>{n.actor}</strong> さんが{n.kind === "mention" ? "あなたをメンションしました" : n.kind === "assigned" ? "あなたを担当にしました" : "返信しました"}
                        <span className="muted"> · {n.boardTitle} · {ago(n.createdAt)}</span>
                      </span>
                      <span className="notif-excerpt">{n.excerpt}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
