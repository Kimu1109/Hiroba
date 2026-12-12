/** Connect a calendar widget to Google Calendar, iCloud or another CalDAV server (D32). */
import { useCallback, useEffect, useState } from "react";
import { IconAlertTriangle, IconBrandApple, IconBrandGoogle, IconCalendarEvent, IconCloud, IconRefresh, IconUnlink, IconX } from "@tabler/icons-react";
import { PALETTE } from "@hiroba/shared";
import { calendarLinksApi, errorMessage, type CalendarLink } from "../api.ts";
import { Ico } from "../icons.tsx";
import { appPath } from "../base.ts";

const PRIVACY: Record<CalendarLink["privacyMode"], string> = {
  full: "すべて見せる",
  title: "タイトルだけ (メモを隠す)",
  busy: "「予定あり」とだけ",
};

const ago = (iso: string | null) => {
  if (!iso) return "まだ同期していません";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? "たった今 同期" : s < 3600 ? `${Math.floor(s / 60)} 分前に同期` : `${new Date(iso).toLocaleString()} に同期`;
};

export function CalendarLinksDialog({ boardId, calId, onClose, onChanged }: { boardId: string; calId: string; onClose(): void; onChanged(): void }) {
  const [links, setLinks] = useState<CalendarLink[] | null>(null);
  const [google, setGoogle] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [adding, setAdding] = useState<null | "icloud" | "caldav" | "ics">(null);

  const load = useCallback(async () => {
    try {
      const r = await calendarLinksApi.list(boardId, calId);
      setLinks(r.links);
      setGoogle(r.google);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [boardId, calId]);
  useEffect(() => {
    void load();
  }, [load]);
  // the first sync runs in the background: look again shortly
  useEffect(() => {
    if (!links?.some((l) => !l.lastSyncedAt && l.status === "ok")) return;
    const t = setTimeout(() => void load(), 1500);
    return () => clearTimeout(t);
  }, [links, load]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog cal-links" role="dialog" aria-modal="true" aria-label="外部カレンダー">
        <div className="row-between">
          <h2>外部カレンダー</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        <p className="small muted">
          つないだカレンダーとこのウィジェットは双方向に同期します。ここで追加した予定は最初につないだカレンダーへ送られます。両方で同時に変えたときは、あとから変えた方が残ります。
        </p>
        {error && <p className="error">{error}</p>}

        {links === null ? (
          <p className="muted">読み込み中…</p>
        ) : (
          links.length > 0 && (
            <ul className="list">
              {links.map((l) => (
                <li key={l.id} className="cal-link">
                  <div className="cal-link-main">
                    <strong>
                      <Ico icon={l.provider === "google" ? IconBrandGoogle : l.provider === "ics" ? IconCalendarEvent : IconCloud} size={16} /> {l.name}
                    </strong>
                    <span className={`small ${l.status === "ok" ? "muted" : "error"}`}>
                      {l.status === "ok" ? (
                        ago(l.lastSyncedAt)
                      ) : (
                        <>
                          <Ico icon={IconAlertTriangle} size={14} /> {l.status === "disconnected" ? "停止中" : "エラー"}: {l.error}
                        </>
                      )}
                      {l.accountName && ` · ${l.accountName} さんが接続`}
                    </span>
                    <label className="small">
                      編集できない人への見せ方{" "}
                      <select value={l.privacyMode} onChange={(e) => act(`p-${l.id}`, () => calendarLinksApi.setPrivacy(boardId, calId, l.id, e.target.value as CalendarLink["privacyMode"]))}>
                        {Object.entries(PRIVACY).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="row swatches" role="group" aria-label={`「${l.name}」の予定の色`}>
                      <button className={`none${l.color === null ? " on" : ""}`} aria-label="色: なし" title="色なし" onClick={() => act(`c-${l.id}`, () => calendarLinksApi.setColor(boardId, calId, l.id, null))} />
                      {PALETTE.map((c) => (
                        <button key={c.id} className={l.color === c.id ? "on" : ""} style={{ background: c.strong }} aria-label={`色: ${c.name}`} title={c.name} onClick={() => act(`c-${l.id}`, () => calendarLinksApi.setColor(boardId, calId, l.id, c.id))} />
                      ))}
                    </div>
                  </div>
                  <div className="cal-link-actions">
                    <button onClick={() => act(`s-${l.id}`, () => calendarLinksApi.sync(boardId, calId, l.id))} disabled={!!busy}>
                      <Ico icon={IconRefresh} size={16} />
                      {busy === `s-${l.id}` ? "同期中…" : "今すぐ同期"}
                    </button>
                    <button
                      className="danger"
                      onClick={() =>
                        confirm(`「${l.name}」との連携を解除しますか？ 取り込んだ予定はボードの予定として残ります (繰り返しの予定は消えます)。`) &&
                        act(`d-${l.id}`, () => calendarLinksApi.remove(boardId, calId, l.id))
                      }
                      disabled={!!busy}
                    >
                      <Ico icon={IconUnlink} size={16} />
                      解除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {adding === "ics" ? (
          <IcsForm boardId={boardId} calId={calId} onCancel={() => setAdding(null)} onDone={() => (setAdding(null), void load(), onChanged())} />
        ) : adding ? (
          <CalDavForm boardId={boardId} calId={calId} icloud={adding === "icloud"} onCancel={() => setAdding(null)} onDone={() => (setAdding(null), void load(), onChanged())} />
        ) : (
          <div className="cal-link-add">
            {google && (
              <button
                onClick={() =>
                  act("google", async () => {
                    const { url } = await calendarLinksApi.googleStart(boardId, calId, appPath());
                    location.href = url;
                  })
                }
                disabled={!!busy}
              >
                <Ico icon={IconBrandGoogle} />
                Google カレンダーをつなぐ
              </button>
            )}
            <button onClick={() => setAdding("icloud")}>
              <Ico icon={IconBrandApple} />
              iCloud をつなぐ
            </button>
            <button onClick={() => setAdding("caldav")}>
              <Ico icon={IconCloud} />
              ほかの CalDAV
            </button>
            <button onClick={() => setAdding("ics")}>
              <Ico icon={IconCalendarEvent} />
              iCal の URL (読み取り専用)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A read-only iCal (.ics) URL: holidays, school events, a published calendar (D60). */
function IcsForm({ boardId, calId, onCancel, onDone }: { boardId: string; calId: string; onCancel(): void; onDone(): void }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="cal-dav"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await calendarLinksApi.addIcs(boardId, calId, url.trim());
          onDone();
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>iCal の URL</h3>
      <p className="small muted">祝日や学校行事など、公開されているカレンダーの URL (.ics / webcal://) を読み取り専用で表示します。30 分ごとに読み直します。URL はほかの人には表示されません。</p>
      <input type="url" pattern="(https?|webcals?)://.+" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… または webcal://…" required aria-label="iCal の URL" />
      {error && <p className="error small">{error}</p>}
      <div className="row-end">
        <button type="button" onClick={onCancel}>
          やめる
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "確認中…" : "つなぐ"}
        </button>
      </div>
    </form>
  );
}

function CalDavForm({ boardId, calId, icloud, onCancel, onDone }: { boardId: string; calId: string; icloud: boolean; onCancel(): void; onDone(): void }) {
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [calendars, setCalendars] = useState<{ url: string; name: string }[] | null>(null);
  const [pick, setPick] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const creds = () => ({ ...(icloud ? {} : { url }), username, password });

  const discover = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await calendarLinksApi.davDiscover(boardId, calId, creds());
      if (!r.calendars.length) setError("書き込めるカレンダーが見つかりませんでした");
      setCalendars(r.calendars);
      setPick(r.calendars[0]?.url ?? "");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const link = async () => {
    setBusy(true);
    setError("");
    try {
      await calendarLinksApi.davLink(boardId, calId, { ...creds(), calendarUrl: pick });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form className="cal-dav" onSubmit={discover}>
      <h3>{icloud ? "iCloud カレンダー" : "CalDAV サーバー"}</h3>
      {icloud && (
        <p className="small muted">
          Apple ID のパスワードではなく「App 用パスワード」を使います。appleid.apple.com にサインインし、「サインインとセキュリティ」→「App 用パスワード」で作成してください。
        </p>
      )}
      {!icloud && (
        <label className="field">
          サーバーの URL
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://cloud.example.com/remote.php/dav/" />
        </label>
      )}
      <label className="field">
        {icloud ? "Apple ID (メールアドレス)" : "ユーザー名"}
        <input value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" />
      </label>
      <label className="field">
        {icloud ? "App 用パスワード" : "パスワード"}
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
      </label>
      {calendars && calendars.length > 0 && (
        <fieldset className="cal-pick">
          <legend>つなぐカレンダー</legend>
          {calendars.map((c) => (
            <label key={c.url} className="row">
              <input type="radio" name="cal" checked={pick === c.url} onChange={() => setPick(c.url)} /> {c.name}
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row-between">
        <button type="button" onClick={onCancel}>
          やめる
        </button>
        {calendars && calendars.length > 0 ? (
          <button type="button" className="primary" onClick={link} disabled={busy || !pick}>
            {busy ? "接続中…" : "このカレンダーをつなぐ"}
          </button>
        ) : (
          <button className="primary" disabled={busy}>
            {busy ? "確認中…" : "ログインしてカレンダーを探す"}
          </button>
        )}
      </div>
      <p className="small muted">パスワードはこのサーバーに暗号化して保存され、同期にだけ使われます。</p>
    </form>
  );
}
