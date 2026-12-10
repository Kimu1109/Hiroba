import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type Board, type Invite, type Member } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";
import { IconX } from "@tabler/icons-react";

const roleLabel = { owner: "オーナー", editor: "編集者", viewer: "閲覧者" } as const;

export function ShareDialog({ board, onClose, onBoardChange }: { board: Board; onClose(): void; onBoardChange(b: Board): void }) {
  const { user } = useAuth();
  const isOwner = board.role === "owner";
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [fresh, setFresh] = useState<Invite | null>(null); // just-created link, shown once
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const boardUrl = `${location.origin}/b/${board.id}`;
  const [wantPublic, setWantPublic] = useState(false);
  const [slug, setSlug] = useState(board.slug ?? suggestSlug(board.title, board.id));
  const [isTop, setIsTop] = useState(false);
  useEffect(() => {
    if (user?.isAdmin) api.adminSettings().then((r) => setIsTop(r.topBoardId === board.id), () => {});
  }, [user?.isAdmin, board.id]);

  const load = useCallback(async () => {
    try {
      setMembers((await api.members(board.id)).members);
      if (isOwner) setInvites((await api.invites(board.id)).invites);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board.id, isOwner]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = (fn: () => Promise<unknown>) => async () => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const copy = async (text: string, key: string) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(key);
    setTimeout(() => setCopied(""), 1500);
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="共有">
        <div className="row-between">
          <h2>共有</h2>
          <button className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        {error && <p className="error">{error}</p>}

        <section>
          <h3>このボードを見られる人</h3>
          {isOwner ? (
            <select
              value={wantPublic ? "public-view" : board.visibility}
              onChange={async (e) => {
                const v = e.target.value as Board["visibility"];
                setError("");
                // a public page needs a URL first: ask for it below
                if (v === "public-view" && !board.slug) return setWantPublic(true);
                setWantPublic(false);
                try {
                  onBoardChange((await api.updateBoard(board.id, { visibility: v })).board);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              <option value="private">メンバーのみ (非公開)</option>
              <option value="link">リンクを知っている全員が閲覧できる</option>
              <option value="public-view">公開ページ (誰でも閲覧でき、検索エンジンにも載る)</option>
            </select>
          ) : (
            <p>{{ private: "メンバーのみ", link: "リンクを知っている全員が閲覧できます", "public-view": "公開ページです" }[board.visibility]}</p>
          )}
          {isOwner && (wantPublic || board.visibility === "public-view") && (
            <form
              className="slug-row"
              onSubmit={async (e) => {
                e.preventDefault();
                setError("");
                try {
                  onBoardChange((await api.updateBoard(board.id, { visibility: "public-view", slug })).board);
                  setWantPublic(false);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              <span className="muted small">{location.origin}/s/</span>
              <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder="my-page" required maxLength={64} aria-label="公開 URL" />
              <button className="primary" disabled={!slug || (slug === board.slug && board.visibility === "public-view")}>
                {board.visibility === "public-view" ? "URL を変更" : "公開する"}
              </button>
            </form>
          )}
          {board.visibility === "public-view" && board.slug && (
            <div className="copy-row">
              <input readOnly value={`${location.origin}/s/${board.slug}`} onFocus={(e) => e.target.select()} aria-label="公開ページの URL" />
              <button onClick={() => copy(`${location.origin}/s/${board.slug}`, "public")}>{copied === "public" ? "コピーしました" : "公開 URL をコピー"}</button>
            </div>
          )}
          {user?.isAdmin && board.visibility === "public-view" && (
            <label className="row small">
              <input
                type="checkbox"
                checked={isTop}
                onChange={async (e) => {
                  try {
                    setIsTop((await api.setTopBoard(e.target.checked ? board.id : null)).topBoardId === board.id);
                  } catch (err) {
                    setError(errorMessage(err));
                  }
                }}
              />
              このボードをサイトのトップページ ({location.origin}/) にする
            </label>
          )}
          <div className="copy-row">
            <input readOnly value={boardUrl} onFocus={(e) => e.target.select()} />
            <button onClick={() => copy(boardUrl, "board")}>{copied === "board" ? "コピーしました" : "リンクをコピー"}</button>
          </div>
          {board.visibility === "private" && <p className="small muted">非公開のボードは、メンバー以外がこのリンクを開いても見られません。</p>}
        </section>

        {isOwner && (
          <section>
            <h3>招待リンク</h3>
            <p className="small muted">リンクを開いてログインした人が、メンバーとして参加します。</p>
            <div className="row">
              <button onClick={run(async () => setFresh((await api.createInvite(board.id, "editor")).invite))}>編集者として招待</button>
              <button onClick={run(async () => setFresh((await api.createInvite(board.id, "viewer")).invite))}>閲覧者として招待</button>
            </div>
            {fresh?.url && (
              <div className="fresh-invite">
                <p className="small">
                  {roleLabel[fresh.role]}用の招待リンクです。<strong>この画面を閉じると再表示できません。</strong>
                </p>
                <div className="copy-row">
                  <input readOnly value={fresh.url} onFocus={(e) => e.target.select()} />
                  <button onClick={() => copy(fresh.url!, "invite")}>{copied === "invite" ? "コピーしました" : "コピー"}</button>
                </div>
              </div>
            )}
            {invites.length > 0 && (
              <ul className="list">
                {invites.map((i) => (
                  <li key={i.id}>
                    <span>
                      {roleLabel[i.role]}用リンク <span className="muted small">{i.createdAt && new Date(i.createdAt).toLocaleString()}</span>
                    </span>
                    <button className="danger" onClick={run(() => api.revokeInvite(board.id, i.id))}>
                      無効にする
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section>
          <h3>メンバー</h3>
          <ul className="list">
            {members.map((m) => (
              <li key={m.id}>
                <span>
                  {m.displayName}
                  {m.id === user?.id && <span className="muted"> (自分)</span>}
                  {m.email && <span className="muted small"> {m.email}</span>}
                </span>
                {m.role === "owner" ? (
                  <span className="muted">オーナー</span>
                ) : isOwner ? (
                  <span className="row">
                    <select value={m.role} onChange={(e) => run(() => api.setMemberRole(board.id, m.id, e.target.value as "editor" | "viewer"))()}>
                      <option value="editor">編集者</option>
                      <option value="viewer">閲覧者</option>
                    </select>
                    <button className="danger" onClick={run(() => api.removeMember(board.id, m.id))}>
                      外す
                    </button>
                  </span>
                ) : m.id === user?.id ? (
                  <button
                    className="danger"
                    onClick={async () => {
                      if (!confirm("このボードから退出しますか？")) return;
                      await api.removeMember(board.id, m.id).catch(() => {});
                      navigate("/boards");
                    }}
                  >
                    退出する
                  </button>
                ) : (
                  <span className="muted">{roleLabel[m.role]}</span>
                )}
              </li>
            ))}
          </ul>
        </section>

        {isOwner && (
          <section className="danger-zone">
            <button
              className="danger"
              onClick={async () => {
                if (!confirm(`ボード「${board.title}」を削除しますか？`)) return;
                await api.deleteBoard(board.id);
                navigate("/boards", { replace: true });
              }}
            >
              ボードを削除
            </button>
          </section>
        )}
      </div>
    </div>
  );
}

/** A URL slug from the title when it is ASCII, else from the board id. */
function suggestSlug(title: string, id: string) {
  const ascii = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return ascii.length >= 3 ? ascii : id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
}
