/** The bell: replies with sticky notes (M11, D77) and checklist assignments. Polls every 30 s and when the tab comes back. */
import { useCallback, useEffect, useState } from "react";
import { IconBell, IconListCheck, IconMessageCircle } from "@tabler/icons-react";
import { notificationsApi, type Notification } from "../api.ts";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? "たった今" : s < 3600 ? `${Math.floor(s / 60)} 分前` : s < 86400 ? `${Math.floor(s / 3600)} 時間前` : new Date(iso).toLocaleDateString();
};

/** What happened, as the design words it (D77). */
function notifText(n: Notification) {
  const who = <strong>{n.actor}</strong>;
  const subj = n.subject ? `「${n.subject}」` : "部品";
  switch (n.kind) {
    case "assigned":
      return <>{who} さんがあなたを担当にしました</>;
    case "sticky_mention":
      return <>{who} さんが返信であなたをメンションしました</>;
    case "sticky_parent":
      return <>{who} さんがあなたの返信に返信しました</>;
    case "sticky_target":
      return <>{who} さんが{subj}に付箋で返信しました</>;
    case "sticky_watch":
      return <>見守っている{subj}に {who} さんが返信しました</>;
    default:
      return <>{who} さんが返信しました</>;
  }
}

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
    // replies on the open board change: our inbox may have too
    window.addEventListener("hiroba:replies", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("hiroba:replies", onVis);
    };
  }, [load]);

  const go = async (n: Notification) => {
    setOpen(false);
    if (!n.read) await notificationsApi.read([n.id]).catch(() => {});
    void load();
    // a checklist item: the checklist itself (threadId is its widget id)
    navigate(n.kind === "assigned" || !n.itemId ? `/b/${n.boardId}#w=${n.threadId}` : `/b/${n.boardId}#w=${n.threadId}&r=${n.itemId}`);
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
            <p className="small muted">通知はありません。返信で @ で呼ばれたり、あなたの返信や部品に返信が付いたり、チェックリストの担当になったりすると、ここに届きます。</p>
          ) : (
            <ul>
              {list.map((n) => (
                <li key={n.id}>
                  <button role="menuitem" className={n.read ? "" : "unread-item"} onClick={() => go(n)}>
                    <Ico icon={n.kind === "assigned" ? IconListCheck : IconMessageCircle} size={16} />
                    <span>
                      <span className="notif-what">
                        {notifText(n)}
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
