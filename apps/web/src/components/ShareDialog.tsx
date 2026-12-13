import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, publishApi, type Board, type GuestPolicy, type Invite, type Member, type MemberRole, type ReplyPolicy } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { navigate } from "../router.ts";
import { Ico } from "../icons.tsx";
import { IconX } from "@tabler/icons-react";
import { absUrl } from "../base.ts";

const roleLabel = { owner: "オーナー", editor: "編集者", participant: "参加者", viewer: "閲覧者", guest: "ゲスト" } as const;
const DEFAULT_REPLY_POLICY: ReplyPolicy = { enabled: true, hideInPublic: false, visitorsAsParticipants: false };

const VISIBILITY: [Board["visibility"], string][] = [
  ["private", "メンバーのみ (非公開)"],
  ["team", "このサイトにログインしている全員が閲覧できる"],
  ["link", "リンクを知っている全員が閲覧できる"],
  ["public-view", "公開ページ (誰でも閲覧でき、検索エンジンにも載る)"],
  ["public-edit", "公開ページ・誰でも書き込める (ゲスト歓迎)"],
];
const isPublicVis = (v: Board["visibility"]) => v === "public-view" || v === "public-edit";

export function ShareDialog({
  board,
  onClose,
  onBoardChange,
  selectedFrameIds = [],
  frameTitle = (id) => id,
}: {
  board: Board;
  onClose(): void;
  onBoardChange(b: Board): void;
  /** frames selected on the board (to limit where guests may write) */
  selectedFrameIds?: string[];
  frameTitle?(id: string): string;
}) {
  const { user } = useAuth();
  const isOwner = board.role === "owner";
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [fresh, setFresh] = useState<Invite | null>(null); // just-created link, shown once
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const boardUrl = absUrl(`/b/${board.id}`);
  const [wantPublic, setWantPublic] = useState<Board["visibility"] | null>(null);
  // optimistic: the checkbox flips at once; on failure the server's state comes back
  const setPolicy = async (patch: Partial<GuestPolicy>) => {
    setError("");
    const before = board;
    onBoardChange({ ...board, guestPolicy: { ...board.guestPolicy, ...patch } });
    try {
      onBoardChange((await api.updateBoard(board.id, { guestPolicy: patch })).board);
    } catch (err) {
      onBoardChange(before);
      setError(errorMessage(err));
    }
  };
  const replyPolicy = board.replyPolicy ?? DEFAULT_REPLY_POLICY;
  const setReplyPolicy = async (patch: Partial<ReplyPolicy>) => {
    setError("");
    const before = board;
    onBoardChange({ ...board, replyPolicy: { ...replyPolicy, ...patch } });
    try {
      onBoardChange((await api.updateBoard(board.id, { replyPolicy: patch })).board);
    } catch (err) {
      onBoardChange(before);
      setError(errorMessage(err));
    }
  };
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

  // optimistic: the radio moves at once, the server's answer (with the publish time) follows
  const setPublishMode = async (mode: "live" | "draft") => {
    const before = board;
    onBoardChange({ ...board, publishMode: mode });
    setError("");
    try {
      onBoardChange({ ...board, ...(await publishApi.setMode(board.id, mode)).board });
    } catch (err) {
      onBoardChange(before);
      setError(errorMessage(err));
    }
  };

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
              value={wantPublic ?? board.visibility}
              onChange={async (e) => {
                const v = e.target.value as Board["visibility"];
                setError("");
                // a public page needs a URL first: ask for it below
                if (isPublicVis(v) && !board.slug) return setWantPublic(v);
                setWantPublic(null);
                try {
                  onBoardChange((await api.updateBoard(board.id, { visibility: v })).board);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              {VISIBILITY.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <p>{VISIBILITY.find(([v]) => v === board.visibility)?.[1]}</p>
          )}
          {isOwner && (wantPublic || isPublicVis(board.visibility)) && (
            <form
              className="slug-row"
              onSubmit={async (e) => {
                e.preventDefault();
                setError("");
                try {
                  const visibility = wantPublic ?? board.visibility;
                  onBoardChange((await api.updateBoard(board.id, { visibility, slug })).board);
                  setWantPublic(null);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              <span className="muted small">{absUrl("/s/")}</span>
              <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder="my-page" required maxLength={64} aria-label="公開 URL" />
              <button className="primary" disabled={!slug || (slug === board.slug && !wantPublic)}>
                {wantPublic ? "公開する" : "URL を変更"}
              </button>
            </form>
          )}
          {isPublicVis(board.visibility) && board.slug && (
            <div className="copy-row">
              <input readOnly value={absUrl(`/s/${board.slug}`)} onFocus={(e) => e.target.select()} aria-label="公開ページの URL" />
              <button onClick={() => copy(absUrl(`/s/${board.slug}`), "public")}>{copied === "public" ? "コピーしました" : "公開 URL をコピー"}</button>
            </div>
          )}
          {user?.isAdmin && isPublicVis(board.visibility) && (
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
              このボードをサイトのトップページ ({absUrl("/")}) にする
            </label>
          )}
          <div className="copy-row">
            <input readOnly value={boardUrl} onFocus={(e) => e.target.select()} />
            <button onClick={() => copy(boardUrl, "board")}>{copied === "board" ? "コピーしました" : "リンクをコピー"}</button>
          </div>
          {board.visibility === "private" && <p className="small muted">非公開のボードは、メンバー以外がこのリンクを開いても見られません。</p>}
          {isOwner && (board.visibility === "public-view" || board.visibility === "link" || board.visibility === "team") && (
            <fieldset className="publish-mode">
              <legend>メンバー以外への見せ方</legend>
              <label className="row">
                <input
                  type="radio"
                  name="publish-mode"
                  checked={board.publishMode === "live"}
                  onChange={() => setPublishMode("live")}
                />
                ライブ: 編集がそのまま見える
              </label>
              <label className="row">
                <input
                  type="radio"
                  name="publish-mode"
                  checked={board.publishMode === "draft"}
                  onChange={() => setPublishMode("draft")}
                />
                下書き: 「公開する」を押したときの状態だけが見える
              </label>
              {board.publishMode === "draft" && (
                <p className="small muted">
                  {board.publishedAt ? `${new Date(board.publishedAt).toLocaleString()} に公開した版を表示中。` : ""}
                  編集者は上部の「公開する」で今の状態を反映できます。
                </p>
              )}
            </fieldset>
          )}
        </section>

        {isOwner && board.visibility === "public-edit" && (
          <section>
            <h3>ゲスト (ログインしていない人) にできること</h3>
            {(
              [
                ["canEdit", "ボードに書き込む"],
                ["canChat", "チャットに書き込む"],
                ["canUploadImage", "画像を追加する"],
                ["canSetDisplayName", "表示名を自分で決める"],
                ["canEditOthers", "ほかの人の書き込みを動かす・消す"],
                ["canVote", "投票する (投票・ドット投票)"],
                ["canReact", "リアクションを付ける"],
                ["canReply", "付箋で返信する"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="row">
                <input type="checkbox" checked={!!board.guestPolicy[k]} onChange={(e) => setPolicy({ [k]: e.target.checked })} />
                {label}
              </label>
            ))}
            <p className="small">
              書き込める場所:{" "}
              <strong>
                {board.guestPolicy.editableFrameIds.length ? board.guestPolicy.editableFrameIds.map(frameTitle).join("、") : "ボード全体"}
              </strong>
            </p>
            <div className="row">
              <button disabled={!selectedFrameIds.length} onClick={() => setPolicy({ editableFrameIds: selectedFrameIds })} title="ボードでフレームを選んでから押してください">
                選択中のフレームに限定
              </button>
              <button disabled={!board.guestPolicy.editableFrameIds.length} onClick={() => setPolicy({ editableFrameIds: [] })}>
                ボード全体にする
              </button>
            </div>
            <p className="small muted">変更すると、つながっているゲストはいったん切断され、新しい設定で入り直します。</p>
          </section>
        )}

        {isOwner && (
          <section>
            <h3>付箋の返信</h3>
            <label className="row">
              <input type="checkbox" checked={replyPolicy.enabled} onChange={(e) => setReplyPolicy({ enabled: e.target.checked })} />
              このボードで返信を使う
            </label>
            {replyPolicy.enabled && (
              <>
                <label className="row">
                  <input type="checkbox" checked={replyPolicy.visitorsAsParticipants} onChange={(e) => setReplyPolicy({ visitorsAsParticipants: e.target.checked })} />
                  ログインした訪問者を参加者として扱う (返信・チャット・投票・リアクション)
                </label>
                <label className="row">
                  <input type="checkbox" checked={replyPolicy.hideInPublic} onChange={(e) => setReplyPolicy({ hideInPublic: e.target.checked })} />
                  公開ページと書き出しで返信を隠す
                </label>
                {replyPolicy.hideInPublic && board.publishMode !== "draft" && board.visibility !== "private" && (
                  <p className="small muted">見えなくするだけです。ボードの中身は訪問者にも届くので、確実に隠すなら公開を「下書き」にしてください。</p>
                )}
              </>
            )}
          </section>
        )}

        {isOwner && (
          <section>
            <h3>招待リンク</h3>
            <p className="small muted">リンクを開いてログインした人が、メンバーとして参加します。参加者は見るほかにチャット・返信・リアクション・投票ができ、閲覧者は見るだけです。</p>
            <div className="row">
              <button onClick={run(async () => setFresh((await api.createInvite(board.id, "editor")).invite))}>編集者として招待</button>
              <button onClick={run(async () => setFresh((await api.createInvite(board.id, "participant")).invite))}>参加者として招待</button>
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
                    <select value={m.role} onChange={(e) => run(() => api.setMemberRole(board.id, m.id, e.target.value as MemberRole))()}>
                      <option value="editor">編集者</option>
                      <option value="participant">参加者</option>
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
