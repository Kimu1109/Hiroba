/** /admin: instance administration (admins only). */
import { useCallback, useEffect, useState } from "react";
import { IconCopy, IconDownload, IconUpload, IconKey, IconLock, IconLockOpen, IconShield, IconUserPlus } from "@tabler/icons-react";
import { adminApi, brandingApi, errorMessage, type Branding, moderationApi, pluginsApi, templateDistApi, templatesApi, type CatalogEntry, type PluginInfo, type AdminBoard, type AdminUser, type Overview, type Report, settingsApi, type MailStatus } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { linkProps } from "../router.ts";
import { appUrl } from "../base.ts";
import { PALETTE } from "@hiroba/shared";
import { UserMenu } from "../components/UserMenu.tsx";
import { Ico, TOOL_ICONS } from "../icons.tsx";
import { loadPlugins } from "../components/PluginWidget.tsx";
import { Brand } from "../components/Brand.tsx";

type Tab = "overview" | "users" | "boards" | "reports" | "plugins" | "templates" | "settings" | "mail";
const TABS: [Tab, string][] = [
  ["overview", "概要"],
  ["users", "ユーザー"],
  ["boards", "ボード"],
  ["reports", "通報"],
  ["plugins", "プラグイン"],
  ["templates", "テンプレート"],
  ["mail", "メール"],
  ["settings", "設定"],
];
const visLabel = { private: "非公開", team: "チーム", link: "リンク共有", "public-view": "公開ページ", "public-edit": "公開・誰でも編集" } as const;
const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);

export function AdminPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState("");
  if (!user?.isAdmin)
    return (
      <main className="auth-page">
        <div className="card auth-card">
          <p>管理者だけが使えるページです。</p>
          <a {...linkProps("/boards")}>ボード一覧へ</a>
        </div>
      </main>
    );
  return (
    <main className="page">
      <header className="page-header">
        <a className="brand" {...linkProps("/boards")}>
          <Brand />
        </a>
        <strong>管理画面</strong>
        <span className="spacer" />
        <UserMenu />
      </header>
      <section className="page-body">
        <div className="tabs" role="tablist">
          {TABS.map(([t, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {label}
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        {tab === "overview" && <OverviewTab onError={setError} />}
        {tab === "users" && <UsersTab onError={setError} me={user.id} />}
        {tab === "boards" && <BoardsTab onError={setError} />}
        {tab === "reports" && <ReportsTab onError={setError} />}
        {tab === "plugins" && <PluginsTab onError={setError} />}
        {tab === "templates" && <TemplatesTab onError={setError} />}
        {tab === "settings" && <SettingsTab onError={setError} />}
        {tab === "mail" && <MailTab onError={setError} />}
      </section>
    </main>
  );
}

function OverviewTab({ onError }: { onError(e: string): void }) {
  const [o, setO] = useState<Overview | null>(null);
  useEffect(() => {
    adminApi.overview().then(setO, (e) => onError(errorMessage(e)));
  }, [onError]);
  if (!o) return <p className="muted">読み込み中…</p>;
  const items: [string, string][] = [
    ["ユーザー", `${o.users} 人${o.disabledUsers ? ` (無効 ${o.disabledUsers})` : ""}`],
    ["ボード", `${o.boards} 枚 (公開 ${o.publicBoards})`],
    ["画像", `${o.images} 枚 · ${bytes(o.imageBytes)}`],
    ["データベース", bytes(o.dbBytes)],
    ["未対応の通報", `${o.openReports} 件`],
    ["最近 30 日のゲスト", `${o.activeGuests} 人`],
    ["いま開かれているボード", `${o.openBoards} 枚 · 接続 ${o.connections}`],
    ["サーバーのメモリ", `${o.memoryMB} MB`],
  ];
  return (
    <dl className="stats">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function LinkBox({ url, note }: { url: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="fresh-invite">
      <p className="small">{note}</p>
      <div className="copy-row">
        <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="リンク" />
        <button
          onClick={async () => {
            await navigator.clipboard?.writeText(url).catch(() => {});
            setCopied(true);
          }}
        >
          <Ico icon={IconCopy} />
          {copied ? "コピーしました" : "コピー"}
        </button>
      </div>
    </div>
  );
}

function UsersTab({ onError, me }: { onError(e: string): void; me: string }) {
  const [q, setQ] = useState("");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [link, setLink] = useState<{ url: string; note: string } | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const load = useCallback(() => adminApi.users(q).then((r) => setUsers(r.users), (e) => onError(errorMessage(e))), [q, onError]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  const run = (fn: () => Promise<unknown>) => async () => {
    onError("");
    try {
      await fn();
      await load();
    } catch (e) {
      onError(errorMessage(e));
    }
  };
  return (
    <>
      <form
        className="admin-create"
        onSubmit={async (e) => {
          e.preventDefault();
          await run(async () => {
            const r = await adminApi.createUser(email, name);
            setLink({ url: r.url, note: `${email} さん用です。このリンクを本人に送ってください。開くとパスワードを決めて使い始められます (7 日間有効)。` });
            setEmail("");
            setName("");
          })();
        }}
      >
        <input type="email" required placeholder="メールアドレス" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="新しいユーザーのメールアドレス" />
        <input required placeholder="表示名" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label="新しいユーザーの表示名" />
        <button className="primary">
          <Ico icon={IconUserPlus} />
          ユーザーを追加
        </button>
      </form>
      {link && <LinkBox {...link} />}
      <input className="admin-search" placeholder="名前・メールで検索" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ユーザーを検索" />
      {users === null ? (
        <p className="muted">読み込み中…</p>
      ) : (
        <ul className="list">
          {users.map((u) => (
            <li key={u.id}>
              <span>
                <strong>{u.displayName}</strong> {u.isAdmin && <span className="badge">管理者</span>} {u.disabled && <span className="badge done">無効</span>}
                <span className="muted small">
                  {" "}
                  {u.email} · ボード {u.boards} 枚 · {new Date(u.createdAt).toLocaleDateString()} 登録
                </span>
              </span>
              <span className="row">
                <button
                  onClick={run(async () => {
                    const r = await adminApi.resetLink(u.id);
                    setLink({ url: r.url, note: `${u.displayName} さんのパスワード再設定リンクです (24 時間有効、1 回だけ使えます)。` });
                  })}
                >
                  <Ico icon={IconKey} />
                  再設定リンク
                </button>
                {u.id !== me && (
                  <>
                    <button onClick={run(() => adminApi.updateUser(u.id, { isAdmin: !u.isAdmin }))}>
                      <Ico icon={IconShield} />
                      {u.isAdmin ? "管理者を外す" : "管理者にする"}
                    </button>
                    <button
                      className={u.disabled ? "" : "danger"}
                      onClick={run(async () => {
                        if (!u.disabled && !confirm(`${u.displayName} さんのアカウントを無効にしますか？ すぐにログアウトされます。`)) return;
                        await adminApi.updateUser(u.id, { disabled: !u.disabled });
                      })}
                    >
                      <Ico icon={u.disabled ? IconLockOpen : IconLock} />
                      {u.disabled ? "有効にする" : "無効にする"}
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function BoardsTab({ onError }: { onError(e: string): void }) {
  const [q, setQ] = useState("");
  const [boards, setBoards] = useState<AdminBoard[] | null>(null);
  useEffect(() => {
    const t = setTimeout(() => adminApi.boards(q).then((r) => setBoards(r.boards), (e) => onError(errorMessage(e))), 250);
    return () => clearTimeout(t);
  }, [q, onError]);
  return (
    <>
      <input className="admin-search" placeholder="タイトル・URL で検索" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ボードを検索" />
      {boards === null ? (
        <p className="muted">読み込み中…</p>
      ) : (
        <ul className="list">
          {boards.map((b) => (
            <li key={b.id}>
              <span>
                <a {...linkProps(`/b/${b.id}`)}>
                  <strong>{b.title}</strong>
                </a>{" "}
                <span className="badge">{visLabel[b.visibility]}</span> {b.openReports > 0 && <span className="badge warn">通報 {b.openReports}</span>}
                <span className="muted small">
                  {" "}
                  {b.owner} ({b.ownerEmail}) · {bytes(b.bytes)} · {new Date(b.updatedAt).toLocaleString()}
                  {b.slug ? ` · /s/${b.slug}` : ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ReportsTab({ onError }: { onError(e: string): void }) {
  const [reports, setReports] = useState<Report[] | null>(null);
  const load = useCallback(() => adminApi.reports().then((r) => setReports(r.reports), (e) => onError(errorMessage(e))), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!reports) return <p className="muted">読み込み中…</p>;
  if (!reports.length) return <p className="muted">未対応の通報はありません。</p>;
  return (
    <ul className="list">
      {reports.map((r) => (
        <li key={r.id} className="report">
          <span>
            <strong>{r.reason}</strong>
            <span className="muted small">
              {" "}
              {r.boardTitle} · {r.reporter} · {new Date(r.createdAt).toLocaleString()}
            </span>
            {r.message && (
              <span className="quote small">
                {r.message.author}: {r.message.body}
              </span>
            )}
          </span>
          <span className="row">
            <a className="button" {...linkProps(`/b/${r.boardId}${r.widgetId ? `#w=${r.widgetId}` : ""}`)}>
              ボードで見る
            </a>
            <button onClick={async () => (await moderationApi.setReport(r.id, "resolved").catch((e) => onError(errorMessage(e))), load())}>対応済み</button>
            <button onClick={async () => (await moderationApi.setReport(r.id, "dismissed").catch((e) => onError(errorMessage(e))), load())}>却下</button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Site branding (M8, D62): name, logo, favicon, accent colour, public header and footer. */
function BrandingEditor({ onError }: { onError(e: string): void }) {
  const { refresh, config } = useAuth();
  const current = config?.branding;
  const [b, setB] = useState<Branding | null>(current ?? null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current && !b) setB(current);
  }, [current, b]);
  if (!b) return null;
  const save = async (patch: Partial<Branding>) => {
    onError("");
    setSaved(false);
    try {
      const r = await brandingApi.save(patch);
      // take back only what was saved: other fields may be in the middle of being edited
      setB((prev) => ({ ...(prev ?? r.branding), ...Object.fromEntries(Object.keys(patch).map((k) => [k, r.branding[k as keyof Branding]])) }) as Branding);
      await refresh();
      setSaved(true);
    } catch (e) {
      onError(errorMessage(e));
    }
  };
  const image = (key: "logo" | "favicon", label: string) => (
    <div className="row">
      <span className="brand-field">{label}</span>
      {b[key] && <img src={appUrl(`${b[key]}/256`)} alt="" className="brand-preview" />}
      <label className="button">
        画像を選ぶ
        <input
          type="file"
          accept="image/*"
          hidden
          aria-label={label}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              const { src } = await brandingApi.upload(f);
              await save({ [key]: src });
            } catch (err) {
              onError(errorMessage(err));
            }
          }}
        />
      </label>
      {b[key] && <button onClick={() => save({ [key]: null })}>外す</button>}
    </div>
  );
  const barEditor = (key: "header" | "footer", label: string) => {
    const bar = b[key];
    const set = (next: Branding["header"]) => setB({ ...b, [key]: next });
    return (
      <fieldset className="brand-bar">
        <legend>{label}</legend>
        <input value={bar.text} maxLength={200} placeholder="短い文 (任意)" aria-label={`${label}の文`} onChange={(e) => set({ ...bar, text: e.target.value })} />
        {bar.links.map((l, i) => (
          <div key={i} className="row">
            <input value={l.label} maxLength={40} placeholder="リンクの名前" aria-label={`${label}のリンク ${i + 1} の名前`} onChange={(e) => set({ ...bar, links: bar.links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
            <input value={l.url} maxLength={500} placeholder="https://… または /s/…" aria-label={`${label}のリンク ${i + 1} の URL`} onChange={(e) => set({ ...bar, links: bar.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
            <button onClick={() => set({ ...bar, links: bar.links.filter((_, j) => j !== i) })} aria-label="このリンクを消す">
              ×
            </button>
          </div>
        ))}
        <div className="row">
          {bar.links.length < 5 && <button onClick={() => set({ ...bar, links: [...bar.links, { label: "", url: "" }] })}>リンクを足す</button>}
          <button className="primary" onClick={() => save({ [key]: { text: bar.text, links: bar.links.filter((l) => l.label && l.url) } })}>
            {label}を保存
          </button>
        </div>
      </fieldset>
    );
  };
  return (
    <section className="branding-editor">
      <h3>サイトのブランド</h3>
      <p className="small muted">サイト名とロゴは画面の左上・ログイン画面・公開ページに、アクセント色はボタンやリンクに、favicon はブラウザのタブに出ます。</p>
      <div className="row">
        <span className="brand-field">サイト名</span>
        <input value={b.siteName} maxLength={40} placeholder="Hiroba" aria-label="サイト名" onChange={(e) => setB({ ...b, siteName: e.target.value })} onBlur={() => b.siteName !== current?.siteName && save({ siteName: b.siteName })} />
      </div>
      {image("logo", "ロゴ")}
      {image("favicon", "favicon")}
      <div className="row swatches" role="group" aria-label="アクセント色">
        <span className="brand-field">アクセント色</span>
        <button className={`none${b.accent === null ? " on" : ""}`} aria-label="アクセント色: 標準" title="標準 (青)" onClick={() => save({ accent: null })} />
        {PALETTE.map((c) => (
          <button key={c.id} className={b.accent === c.id ? "on" : ""} style={{ background: c.strong }} aria-label={`アクセント色: ${c.name}`} title={c.name} onClick={() => save({ accent: c.id })} />
        ))}
      </div>
      {barEditor("header", "公開ページのヘッダー")}
      {barEditor("footer", "公開ページのフッター")}
      {saved && (
        <p className="small ok-text" role="status">
          保存しました
        </p>
      )}
    </section>
  );
}

function SettingsTab({ onError }: { onError(e: string): void }) {
  const [s, setS] = useState<{ topBoardId: string | null; allowSignup: boolean; allowSignupFromEnv: boolean } | null>(null);
  const { refresh } = useAuth();
  useEffect(() => {
    adminApi.settings().then(setS, (e) => onError(errorMessage(e)));
  }, [onError]);
  if (!s) return <p className="muted">読み込み中…</p>;
  return (
    <div className="settings-list">
      <BrandingEditor onError={onError} />
      <label className="row">
        <input
          type="checkbox"
          checked={s.allowSignup}
          onChange={async (e) => {
            try {
              const r = await adminApi.saveSettings({ allowSignup: e.target.checked });
              setS({ ...s, allowSignup: r.allowSignup });
              await refresh();
            } catch (err) {
              onError(errorMessage(err));
            }
          }}
        />
        誰でもアカウントを作れるようにする
      </label>
      <p className="small muted">
        オフのときは、招待リンクを受け取った人と、ここで追加したユーザーだけが登録できます。(環境変数 ALLOW_SIGNUP の値: {s.allowSignupFromEnv ? "オン" : "オフ"}。ここでの設定が優先されます)
      </p>
      <p className="small">
        トップページ: {s.topBoardId ? <a {...linkProps("/")}>設定済み (表示する)</a> : "なし (ログイン画面)"}{" "}
        <span className="muted">— 変更は公開ページのボードの「共有」から行えます。</span>
      </p>
      {s.topBoardId && (
        <button
          onClick={async () => {
            await adminApi.saveSettings({ topBoardId: null }).catch((e) => onError(errorMessage(e)));
            setS({ ...s, topBoardId: null });
            await refresh();
          }}
        >
          トップページの設定を外す
        </button>
      )}
    </div>
  );
}

function PluginsTab({ onError }: { onError(e: string): void }) {
  const [list, setList] = useState<(PluginInfo & { installedAt: string; size: number })[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    pluginsApi.adminList().then((r) => setList(r.plugins), (e) => onError(errorMessage(e)));
    void loadPlugins(true); // boards opened from now on see the change
  }, [onError]);
  useEffect(load, [load]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    onError("");
    try {
      await fn();
      load();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-plugins">
      <p className="small muted">
        プラグインは、ほかの人が作った部品です。manifest.json と index.html を入れた zip を追加します。
        プラグインはボードとは切り離された環境 (ネットワークに接続できない iframe) で動き、自分の部品のデータだけを読み書きできます。
      </p>
      <label className="button primary import-btn">
        <Ico icon={TOOL_ICONS.plugin} />
        {busy ? "追加中…" : "プラグインを追加 (.zip)"}
        <input
          type="file"
          accept=".zip,application/zip"
          hidden
          disabled={busy}
          aria-label="プラグインを追加"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void act(() => pluginsApi.install(f));
          }}
        />
      </label>
      <UrlInstall onDone={load} onError={onError} />
      <Catalogs onDone={load} onError={onError} installed={list ?? []} />
      <h3>導入済み</h3>
      {list === null ? (
        <p className="muted">読み込み中…</p>
      ) : list.length === 0 ? (
        <p className="muted">プラグインはまだありません。リポジトリの plugins/examples に見本があります。</p>
      ) : (
        <ul className="list">
          {list.map((p) => (
            <li key={p.id}>
              <span>
                <strong>{p.name}</strong> <span className="badge">{p.version}</span> {!p.enabled && <span className="badge done">無効</span>}
                <br />
                <span className="small muted">
                  {p.id} · {p.description} · {bytes(p.size)}
                </span>
              </span>
              <span className="row">
                <a className="button" href={pluginsApi.downloadUrl(p.id)} download title="zip で書き出す (共有・カタログ用)" aria-label={`${p.name} を書き出す`}>
                  <Ico icon={IconDownload} size={16} />
                </a>
                <button onClick={() => act(() => pluginsApi.setEnabled(p.id, !p.enabled))} disabled={busy}>
                  {p.enabled ? "無効にする" : "有効にする"}
                </button>
                <button className="danger" onClick={() => confirm(`「${p.name}」を削除しますか？ ボード上のこのプラグインの部品は表示されなくなります。`) && act(() => pluginsApi.remove(p.id))} disabled={busy}>
                  削除
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Install from a URL (with an optional SHA-256 to check the download against). */
function UrlInstall({ onDone, onError }: { onDone(): void; onError(e: string): void }) {
  const [url, setUrl] = useState("");
  const [sha256, setSha] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="plugin-url"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        onError("");
        try {
          await pluginsApi.installUrl({ url: url.trim(), ...(sha256.trim() ? { sha256: sha256.trim() } : {}) });
          setUrl("");
          setSha("");
          onDone();
        } catch (err) {
          onError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (プラグインの zip)" required aria-label="プラグインの URL" />
      <input value={sha256} onChange={(e) => setSha(e.target.value)} placeholder="SHA-256 (任意: 指定すると一致しないときは導入しない)" pattern="[0-9a-fA-F]{64}" aria-label="SHA-256" />
      <button disabled={busy}>{busy ? "取得中…" : "URL から追加"}</button>
    </form>
  );
}

/** Catalogs: lists of plugins (with pinned SHA-256) the admin trusts; install and update from them. */
function Catalogs({ onDone, onError, installed }: { onDone(): void; onError(e: string): void; installed: PluginInfo[] }) {
  const [urls, setUrls] = useState<string | null>(null);
  const [entries, setEntries] = useState<CatalogEntry[] | null>(null);
  const [errors, setErrors] = useState<{ catalog: string; message: string }[]>([]);
  const [busy, setBusy] = useState("");
  const loadCatalog = useCallback(() => {
    pluginsApi.catalog().then((r) => (setEntries(r.entries), setErrors(r.errors)), (e) => onError(errorMessage(e)));
  }, [onError]);
  useEffect(() => {
    pluginsApi.catalogs().then((r) => setUrls(r.catalogs.join("\n")), (e) => onError(errorMessage(e)));
    loadCatalog();
  }, [loadCatalog, onError, installed.length]);
  const install = async (e: CatalogEntry) => {
    setBusy(e.id);
    onError("");
    try {
      await pluginsApi.installUrl({ url: e.url, sha256: e.sha256, id: e.id });
      onDone();
      loadCatalog();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="plugin-catalogs">
      <h3>カタログ</h3>
      <p className="small muted">カタログは、プラグインの一覧 (JSON) です。信頼できる配布元の URL だけを登録してください。カタログに書かれた SHA-256 と一致しない zip は導入しません。</p>
      {urls !== null && (
        <form
          className="catalog-urls"
          onSubmit={async (e) => {
            e.preventDefault();
            onError("");
            try {
              await pluginsApi.setCatalogs(urls.split("\n").map((u) => u.trim()).filter(Boolean));
              loadCatalog();
            } catch (err) {
              onError(errorMessage(err));
            }
          }}
        >
          <textarea value={urls} onChange={(e) => setUrls(e.target.value)} rows={2} placeholder="https://example.com/hiroba-plugins.json (1 行に 1 つ)" aria-label="カタログの URL" />
          <button>カタログを保存</button>
        </form>
      )}
      {errors.map((e) => (
        <p key={e.catalog} className="error small">
          {e.catalog}: {e.message}
        </p>
      ))}
      {entries && entries.length > 0 && (
        <ul className="list">
          {entries.map((e) => (
            <li key={`${e.catalog}-${e.id}`}>
              <span>
                <strong>{e.name}</strong> <span className="badge">{e.version}</span>
                {e.update && <span className="badge">更新あり ({e.installed} → {e.version})</span>}
                <br />
                <span className="small muted">
                  {e.catalog} · {e.description}
                </span>
              </span>
              {e.installed && !e.update ? (
                <span className="small muted">導入済み</span>
              ) : (
                <button className={e.update ? "primary" : ""} onClick={() => install(e)} disabled={!!busy}>
                  {busy === e.id ? "導入中…" : e.update ? "更新する" : "導入する"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}


/** Template distribution (M7): template files from catalogs, URLs or uploads become templates for everyone. */
function TemplatesTab({ onError }: { onError(e: string): void }) {
  const [shared, setShared] = useState<{ id: string; title: string; description: string; ownerName: string }[] | null>(null);
  const [urls, setUrls] = useState<string | null>(null);
  const [entries, setEntries] = useState<CatalogEntry[] | null>(null);
  const [errors, setErrors] = useState<{ catalog: string; message: string }[]>([]);
  const [url, setUrl] = useState("");
  const [sha256, setSha] = useState("");
  const [busy, setBusy] = useState("");
  const [done, setDone] = useState("");
  const load = useCallback(() => {
    templatesApi.list().then((r) => setShared(r.shared), (e) => onError(errorMessage(e)));
    templateDistApi.catalog().then((r) => (setEntries(r.entries), setErrors(r.errors)), (e) => onError(errorMessage(e)));
  }, [onError]);
  useEffect(() => {
    templateDistApi.catalogs().then((r) => setUrls(r.catalogs.join("\n")), (e) => onError(errorMessage(e)));
    load();
  }, [load, onError]);
  const act = async (key: string, fn: () => Promise<{ template: { title: string } }>) => {
    setBusy(key);
    onError("");
    setDone("");
    try {
      const r = await fn();
      setDone(`「${r.template.title}」をテンプレートに追加しました`);
      load();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="admin-plugins admin-templates">
      <p className="small muted">
        ほかのサーバーで作られたテンプレートを追加できます。追加したテンプレートは、全員の「新しいボード」の一覧に出ます。
        テンプレートのファイルは、テンプレートとして公開したボードの「管理 → テンプレートのファイルを書き出す」で作れます。
      </p>
      <label className="button primary import-btn">
        <Ico icon={IconUpload} />
        {busy === "file" ? "追加中…" : "テンプレートのファイルを追加 (.zip)"}
        <input
          type="file"
          accept=".zip,application/zip"
          hidden
          disabled={!!busy}
          aria-label="テンプレートのファイルを追加"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void act("file", () => templateDistApi.install(f));
          }}
        />
      </label>
      <form
        className="plugin-url"
        onSubmit={(e) => {
          e.preventDefault();
          void act("url", () => templateDistApi.installUrl({ url: url.trim(), ...(sha256.trim() ? { sha256: sha256.trim() } : {}) })).then(() => (setUrl(""), setSha("")));
        }}
      >
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (テンプレートのファイル)" required aria-label="テンプレートの URL" />
        <input value={sha256} onChange={(e) => setSha(e.target.value)} placeholder="SHA-256 (任意: 指定すると一致しないときは追加しない)" pattern="[0-9a-fA-F]{64}" aria-label="テンプレートの SHA-256" />
        <button disabled={!!busy}>{busy === "url" ? "取得中…" : "URL から追加"}</button>
      </form>
      {done && <p className="small ok-text" role="status">{done}</p>}
      <section className="plugin-catalogs template-catalogs">
        <h3>カタログ</h3>
        <p className="small muted">カタログは、テンプレートの一覧 (JSON) です。信頼できる配布元の URL だけを登録してください。カタログに書かれた SHA-256 と一致しないファイルは追加しません。</p>
        {urls !== null && (
          <form
            className="catalog-urls"
            onSubmit={async (e) => {
              e.preventDefault();
              onError("");
              try {
                await templateDistApi.setCatalogs(urls.split("\n").map((u) => u.trim()).filter(Boolean));
                load();
              } catch (err) {
                onError(errorMessage(err));
              }
            }}
          >
            <textarea value={urls} onChange={(e) => setUrls(e.target.value)} rows={2} placeholder="https://example.com/hiroba-templates.json (1 行に 1 つ)" aria-label="テンプレートのカタログの URL" />
            <button>カタログを保存</button>
          </form>
        )}
        {errors.map((e) => (
          <p key={e.catalog} className="error small">
            {e.catalog}: {e.message}
          </p>
        ))}
        {entries && entries.length > 0 && (
          <ul className="list">
            {entries.map((e) => (
              <li key={`${e.catalog}-${e.id}`}>
                <span>
                  <strong>{e.name}</strong> <span className="badge">{e.version}</span>
                  {e.update && <span className="badge">更新あり ({e.installed} → {e.version})</span>}
                  <br />
                  <span className="small muted">
                    {e.catalog} · {e.description}
                  </span>
                </span>
                {e.installed && !e.update ? (
                  <span className="small muted">追加済み</span>
                ) : (
                  <button
                    className={e.update ? "primary" : ""}
                    disabled={!!busy}
                    onClick={() => act(e.id, () => templateDistApi.installUrl({ url: e.url, sha256: e.sha256, id: e.id, version: e.version, description: e.description }))}
                  >
                    {busy === e.id ? "追加中…" : e.update ? "更新する" : "追加する"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <h3>サーバーのテンプレート</h3>
      {shared === null ? (
        <p className="muted">読み込み中…</p>
      ) : shared.length === 0 ? (
        <p className="muted">まだありません。</p>
      ) : (
        <ul className="list">
          {shared.map((t) => (
            <li key={t.id}>
              <span>
                <a {...linkProps(`/b/${t.id}`)}>
                  <strong>{t.title}</strong>
                </a>
                <br />
                <span className="small muted">
                  {t.ownerName}
                  {t.description ? ` · ${t.description}` : ""}
                </span>
              </span>
              <a className="button" href={templateDistApi.fileUrl(t.id)} download title="テンプレートのファイルとして書き出す (共有・カタログ用)" aria-label={`${t.title} をテンプレートのファイルとして書き出す`}>
                <Ico icon={IconDownload} size={16} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Email (M10, D68): is SMTP set up, what waits, what failed, and a test mail. */
function MailTab({ onError }: { onError(e: string): void }) {
  const [st, setSt] = useState<MailStatus | null>(null);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    settingsApi.mailStatus().then(setSt, (e) => onError(errorMessage(e)));
  }, [onError]);
  if (!st) return <p className="muted">読み込み中…</p>;
  return (
    <div className="settings-list">
      {st.enabled ? (
        <p>
          メールを送れます (送信元: <code>{st.from}</code>)。この 24 時間に送ったメール: {st.sentToday} 通、送信待ち: {st.waiting} 通、送れなかったメール: {st.failed} 通。
        </p>
      ) : (
        <p>
          メールは送りません。環境変数 <code>SMTP_URL</code> (例: <code>smtps://user:pass@smtp.example.com:465</code>) と <code>MAIL_FROM</code> を設定すると、通知メール・アドレスの確認・パスワードの再設定メールが使えます。
        </p>
      )}
      {st.enabled && (
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            setNote("");
            try {
              const r = await settingsApi.testMail(to || undefined);
              setSt(r.status);
              setNote(r.status.retrying.length ? "送れませんでした。下の内容を確かめてください (時間をおいて送り直します)" : "テストメールを送りました");
            } catch (err) {
              onError(errorMessage(err));
            }
          }}
        >
          <input type="email" value={to} placeholder="あて先 (空なら自分)" onChange={(e) => setTo(e.target.value)} />
          <button>テストメールを送る</button>
        </form>
      )}
      {note && <p className="small">{note}</p>}
      {st.retrying.length > 0 && (
        <>
          <strong className="small">送り直し待ち</strong>
          <ul className="list">
            {st.retrying.map((f, i) => (
              <li key={i}>
                <span>{f.to} — {f.subject}</span>
                <span className="small muted">{f.attempts} 回失敗: {f.error}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {st.failures.length > 0 && (
        <>
          <strong className="small">送れなかったメール (24 時間試して諦めたもの)</strong>
          <ul className="list">
            {st.failures.map((f, i) => (
              <li key={i}>
                <span>{f.to} — {f.subject}</span>
                <span className="small muted">{new Date(f.at).toLocaleString()}: {f.error}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
