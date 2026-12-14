/** Board moderation for the owner (and instance admins): recent writers, reports, bans. */
import { useCallback, useEffect, useState } from "react";
import { IconArrowBackUp, IconBan, IconCheck, IconCopy, IconDownload, IconWorldDownload, IconEye, IconX } from "@tabler/icons-react";
import { errorMessage, moderationApi, templatesApi, templateDistApi, type Actor, type Ban, type Board, type Report, settingsApi, type SiteBoard } from "../api.ts";
import { Ico } from "../icons.tsx";
import { navigate } from "../router.ts";
import { FONT_KINDS, FONT_LABELS, FONT_STACKS, type FontKind } from "@hiroba/shared";
import { appUrl } from "../base.ts";

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? "たった今" : s < 3600 ? `${Math.floor(s / 60)} 分前` : s < 86400 ? `${Math.floor(s / 3600)} 時間前` : new Date(iso).toLocaleString();
};

export function ModerationDialog({
  board,
  onClose,
  onJump,
  onDone,
  look,
}: {
  board: Board;
  onClose(): void;
  onJump(widgetId: string): void;
  onDone(msg: string): void;
  /** the board's look (M8): its default font; only the owner changes it */
  look?: {
    defaultFont?: FontKind;
    setDefaultFont(f: FontKind | undefined): void;
    /** the board's uploaded images, and the one its public page shows in link previews (M8) */
    images: string[];
    ogImage?: string;
    setOgImage(src: string | undefined): void;
    /** reactions on widgets (M9, D66) */
    reactions: boolean;
    setReactions(on: boolean): void;
  };
}) {
  const [tab, setTab] = useState<"activity" | "reports" | "bans" | "data" | "look">("activity");
  const [actors, setActors] = useState<Actor[] | null>(null);
  const [reports, setReports] = useState<Report[] | null>(null);
  const [bans, setBans] = useState<Ban[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, r, b] = await Promise.all([moderationApi.activity(board.id), moderationApi.reports(board.id), moderationApi.bans(board.id)]);
      setActors(a.actors);
      setReports(r.reports);
      setBans(b.bans);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError("");
    try {
      const msg = await fn();
      if (msg) onDone(msg);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const revert = (a: Actor) =>
    act(async () => {
      const del = confirm(`${a.name} の書き込み (${a.widgets} 個) をすべて取り消します。\nチャットの発言も消しますか？ (OK: 消す / キャンセル: 残す)`);
      const r = await moderationApi.revert(board.id, a.actorKey, del);
      const { restored, removed, messages } = r.reverted;
      return `${a.name} の書き込みを取り消しました (元に戻した ${restored} / 消した ${removed}${messages ? ` / 発言 ${messages}` : ""})`;
    });
  const ban = (a: Actor) =>
    act(async () => {
      const reason = prompt(`${a.name} をこのボードから締め出します。理由 (任意):`, "");
      if (reason === null) return;
      const r = await moderationApi.ban(board.id, a.actorKey, a.guest, reason);
      return `${a.name} を締め出しました${r.ipBanned ? " (接続元も)" : ""}`;
    });

  const openReports = reports?.length ?? 0;
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide" role="dialog" aria-modal="true" aria-label="ボードの管理">
        <div className="row-between">
          <h2>ボードの管理</h2>
          <button className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "activity"} className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>
            最近の書き込み
          </button>
          <button role="tab" aria-selected={tab === "reports"} className={tab === "reports" ? "on" : ""} onClick={() => setTab("reports")}>
            通報{openReports ? ` (${openReports})` : ""}
          </button>
          <button role="tab" aria-selected={tab === "bans"} className={tab === "bans" ? "on" : ""} onClick={() => setTab("bans")}>
            締め出し中{bans?.length ? ` (${bans.length})` : ""}
          </button>
          <button role="tab" aria-selected={tab === "data"} className={tab === "data" ? "on" : ""} onClick={() => setTab("data")}>
            複製・書き出し
          </button>
          {look && board.role === "owner" && (
            <button role="tab" aria-selected={tab === "look"} className={tab === "look" ? "on" : ""} onClick={() => setTab("look")}>
              見た目
            </button>
          )}
        </div>
        {error && <p className="error">{error}</p>}

        {tab === "activity" &&
          (actors === null ? (
            <p className="muted">読み込み中…</p>
          ) : actors.length === 0 ? (
            <p className="muted">まだ書き込みはありません。</p>
          ) : (
            <ul className="list">
              {actors.map((a) => (
                <li key={a.actorKey}>
                  <span>
                    <strong>{a.name}</strong> {a.guest && <span className="badge">ゲスト</span>}
                    {a.reverted && <span className="badge done">取り消し済み</span>}
                    <span className="muted small">
                      {" "}
                      {a.reverted ? "" : `${a.widgets} 個 (うち新規 ${a.created}) · `}
                      {ago(a.lastAt)}
                    </span>
                  </span>
                  <span className="row">
                    <button onClick={() => revert(a)} disabled={busy || a.reverted} title="この人の書き込みをすべて取り消す">
                      <Ico icon={IconArrowBackUp} />
                      取り消す
                    </button>
                    {a.actorKey !== `u:${board.ownerId}` && (
                      <button className="danger" onClick={() => ban(a)} disabled={busy} title="このボードから締め出す">
                        <Ico icon={IconBan} />
                        締め出す
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ))}

        {tab === "reports" &&
          (reports === null ? (
            <p className="muted">読み込み中…</p>
          ) : reports.length === 0 ? (
            <p className="muted">未対応の通報はありません。</p>
          ) : (
            <ul className="list">
              {reports.map((r) => (
                <li key={r.id} className="report">
                  <span>
                    <strong>{r.reason}</strong>
                    <span className="muted small">
                      {" "}
                      {r.reporter} · {ago(r.createdAt)}
                    </span>
                    {r.message && (
                      <span className="quote small">
                        {r.message.author}: {r.message.body}
                      </span>
                    )}
                  </span>
                  <span className="row">
                    {r.widgetId && (
                      <button onClick={() => onJump(r.widgetId!)}>
                        <Ico icon={IconEye} />
                        見る
                      </button>
                    )}
                    <button onClick={() => act(async () => void (await moderationApi.setReport(r.id, "resolved")))} disabled={busy}>
                      <Ico icon={IconCheck} />
                      対応済み
                    </button>
                    <button onClick={() => act(async () => void (await moderationApi.setReport(r.id, "dismissed")))} disabled={busy}>
                      却下
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ))}

        {tab === "bans" &&
          (bans === null ? (
            <p className="muted">読み込み中…</p>
          ) : bans.length === 0 ? (
            <p className="muted">締め出している人はいません。</p>
          ) : (
            <ul className="list">
              {bans.map((b) => (
                <li key={b.id}>
                  <span>
                    <strong>{b.label}</strong>
                    <span className="muted small">
                      {" "}
                      {{ user: "アカウント", guest: "ゲスト", ip: "接続元" }[b.type]}
                      {b.reason ? ` · ${b.reason}` : ""} · {b.until ? `${new Date(b.until).toLocaleString()} まで` : "解除するまで"}
                    </span>
                  </span>
                  <button onClick={() => act(async () => void (await moderationApi.unban(board.id, b.id)))} disabled={busy}>
                    解除
                  </button>
                </li>
              ))}
            </ul>
          ))}
        {tab === "look" && look && (
          <section>
            <label className="field">
              ボードの既定のフォント
              <select aria-label="ボードの既定のフォント" value={look.defaultFont ?? ""} onChange={(e) => look.setDefaultFont((e.target.value || undefined) as FontKind | undefined)}>
                <option value="">ゴシック (標準)</option>
                {FONT_KINDS.map((f) => (
                  <option key={f} value={f} style={{ fontFamily: FONT_STACKS[f] }}>
                    {FONT_LABELS[f]}
                  </option>
                ))}
              </select>
            </label>
            <p className="small muted">フォントを選んでいない部品の文字がこのフォントになります。部品ごとの設定が優先されます。</p>
            <label className="row">
              <input type="checkbox" checked={look.reactions} onChange={(e) => look.setReactions(e.target.checked)} />
              付箋などにリアクション (👍 など) を付けられるようにする
            </label>
            <h3>公開ページのプレビュー画像</h3>
            <p className="small muted">SNS やチャットでリンクを貼ったときに出る画像です。選ばないときはボードの最初の画像になります。</p>
            <div className="og-picks" role="group" aria-label="プレビュー画像">
              <button className={!look.ogImage ? "on" : ""} onClick={() => look.setOgImage(undefined)}>
                自動
              </button>
              {look.images.map((src) => (
                <button key={src} className={look.ogImage === src ? "on" : ""} onClick={() => look.setOgImage(src)} aria-label="この画像にする">
                  <img src={appUrl(`${src}/256`)} alt="" />
                </button>
              ))}
            </div>
          </section>
        )}
        {tab === "data" && (
          <div className="export-box">
            <p>
              ボードの中身 (ウィジェット・チャット・カレンダーの予定・画像) を 1 つの .zip にまとめて保存します。
              ボード一覧の「読み込む」から、このサーバーや別の Hiroba に新しいボードとして取り込めます。
            </p>
            <a className="button primary" href={appUrl(`/api/boards/${board.id}/export`)} download>
              <Ico icon={IconDownload} />
              .zip で書き出す
            </a>
            <p className="small muted">共有の設定・メンバー・締め出し・履歴は含まれません。チャットの発言者は名前だけが残ります。</p>
            <hr />
            <a className="button" href={appUrl(`/api/boards/${board.id}/static`)} download>
              <Ico icon={IconWorldDownload} />
              静的サイトとして書き出す (.zip)
            </a>
            <a className="button" href={appUrl(`/api/boards/${board.id}/static?layout=canvas`)} download>
              <Ico icon={IconWorldDownload} />
              ボード全体をパン・ズームできるサイトとして書き出す (.zip)
            </a>
            <p className="small muted">
              index.html と画像だけのサイトです。どこのウェブサーバーにも置けます。1 つ目はフレームが 1 つずつの節になる読み物、2 つ目はボードと同じ配置のまま、ドラッグやピンチで動かして見るページです。ボタンはページ内リンクになります
              {board.publishMode === "draft" ? " (下書きモードなので、公開済みの版を書き出します)" : ""}。チャットは表示されず、カレンダーは 90 日先までの予定の一覧になります。
            </p>
            <SiteBox boardId={board.id} title={board.title} />
            <TemplateBox boardId={board.id} />
          </div>
        )}
        <p className="small muted">取り消しや締め出しの前の状態は「履歴」に残ります。</p>
      </div>
    </div>
  );
}

/** Duplicate the board, or offer it to everyone on this server as a template (M4). */
function TemplateBox({ boardId }: { boardId: string }) {
  const [state, setState] = useState<{ shared: boolean; description: string; includeReplies: boolean } | null>(null);
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    templatesApi.shared(boardId).then(
      (s) => (setState(s), setDescription(s.description)),
      (e) => setError(errorMessage(e)),
    );
  }, [boardId]);
  const save = async (shared: boolean, includeReplies = state?.includeReplies ?? false) => {
    const before = state;
    setState({ shared, description: shared ? description : "", includeReplies: shared && includeReplies }); // optimistic: the box flips at once
    setError("");
    try {
      await templatesApi.setShared(boardId, shared, description, shared && includeReplies);
    } catch (e) {
      setState(before);
      setError(errorMessage(e));
    }
  };
  return (
    <>
      <hr />
      <button
        onClick={async () => {
          setBusy(true);
          try {
            const { board } = await templatesApi.duplicate(boardId);
            navigate(`/b/${board.id}`);
          } catch (e) {
            setError(errorMessage(e));
            setBusy(false);
          }
        }}
        disabled={busy}
      >
        <Ico icon={IconCopy} />
        このボードを複製
      </button>
      <p className="small muted">部品と画像と返信をコピーした新しい非公開ボードを作ります (チャットと予定はコピーしません)。</p>
      {state && (
        <div className="template-share">
          <label className="row">
            <input type="checkbox" checked={state.shared} onChange={(e) => void save(e.target.checked)} />
            このサーバーの全員にテンプレートとして公開する
          </label>
          <p className="small muted">公開すると、ほかの人が「新しいボード」からこのボードの形をコピーして使えます。ボード自体は見えるようになりません。</p>
          {state.shared && (
            <label className="field">
              説明
              <input value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} onBlur={() => description !== state.description && void save(true)} />
            </label>
          )}
          {state.shared && (
            <label className="row">
              <input type="checkbox" checked={state.includeReplies} onChange={(e) => void save(true, e.target.checked)} />
              返信を含める (メンバーだけの返信は入りません)
            </label>
          )}
          {state.shared && (
            <>
              <a className="button" href={templateDistApi.fileUrl(boardId)} download>
                <Ico icon={IconWorldDownload} />
                テンプレートのファイルを書き出す (.zip)
              </a>
              <p className="small muted">ほかの Hiroba サーバーの管理者が「管理画面 → テンプレート」で追加できるファイルです (部品と画像だけ。チャットと予定は入りません)。</p>
            </>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}


/** A site of several boards (M10, D70): this board and the public boards its links lead to, in one zip. */
function SiteBox({ boardId, title }: { boardId: string; title: string }) {
  const [list, setList] = useState<{ boards: SiteBoard[]; max: number } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [layout, setLayout] = useState<"canvas" | "article">("canvas");
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = async () => {
    setError("");
    try {
      const r = await settingsApi.siteBoards(boardId);
      setList(r);
      setChosen(new Set(r.boards.filter((b) => b.ok).slice(0, r.max).map((b) => b.id)));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const REASON = { not_public: "公開ページがありません", no_access: "開けないボード" } as const;
  return (
    <div className="site-box">
      <hr />
      {!list ? (
        <button onClick={open}>
          <Ico icon={IconWorldDownload} />
          リンクでつながったボードもまとめて静的サイトにする…
        </button>
      ) : (
        <>
          <strong>つながったボードをまとめたサイト</strong>
          <p className="small muted" style={{ margin: 0 }}>
            このボードのボタンやテキストのリンクからたどれる、公開ページのあるボードを選べます ({list.max} 個まで)。サイトの中のボード同士のリンクはサイトの中でつながり、入れなかったボードへのリンクは公開ページへのリンクになります。
          </p>
          <ul className="site-boards">
            {list.boards.map((b) => (
              <li key={b.id} className={b.ok ? "" : "off"}>
                <input
                  type="checkbox"
                  disabled={!b.ok || b.id === boardId}
                  checked={chosen.has(b.id)}
                  aria-label={b.title || "開けないボード"}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(b.id);
                    else next.delete(b.id);
                    setChosen(next);
                  }}
                />
                <span>{b.title || "(開けないボード)"}</span>
                <span className="depth">{b.depth === 0 ? "このボード" : `${b.depth} 段先`}</span>
                {!b.ok && b.reason && <span className="small">{REASON[b.reason]}</span>}
              </li>
            ))}
          </ul>
          <label className="row">
            サイトの名前
            <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="row">
            <button className={layout === "canvas" ? "on" : ""} onClick={() => setLayout("canvas")}>パン・ズーム</button>
            <button className={layout === "article" ? "on" : ""} onClick={() => setLayout("article")}>読み物</button>
          </div>
          <button
            className="primary"
            disabled={busy || chosen.size > list.max}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const blob = await settingsApi.staticSite(boardId, { boards: [...chosen].filter((id) => id !== boardId), layout, name: name.trim() || undefined });
                const a = document.createElement("a");
                a.href = URL.createObjectURL(blob);
                a.download = `${(name.trim() || title).replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "site"}-site.zip`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Ico icon={IconWorldDownload} />
            {busy ? `${chosen.size} 個のボードを書き出しています…` : `${chosen.size} 個のボードを書き出す (.zip)`}
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
