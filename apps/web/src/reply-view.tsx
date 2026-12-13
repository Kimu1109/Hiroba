/**
 * How a reply sticky (M11, D74) looks on the board: its text with @names and
 * links, thumbnails, a link card and the "name · date" line. Shared by the
 * canvas, the phone layout and the side list.
 */
import { createContext, useContext, useEffect, useState } from "react";
import { replyFill, replyProps, type ReplyProps, type WidgetData } from "@hiroba/shared";
import { IconLayoutBoard, IconLock } from "@tabler/icons-react";
import { api, type Member } from "./api.ts";
import { useBoard } from "./board-context.tsx";
import { Ico } from "./icons.tsx";
import { useStore } from "./richtext.tsx";
import { LinkedText } from "./widgets.tsx";

export interface ReplyViewState {
  /** replies written after this (by others) get the unread dot */
  readAt: number | null;
  me: string | null;
  /** the reply that was just jumped to (from a notification) */
  flash: string | null;
  assetsUrl: string;
  /** show an image large */
  openImage(src: string): void;
}

export const ReplyViewContext = createContext<ReplyViewState | null>(null);

export const replyDate = (t: number) => {
  const d = new Date(t);
  const now = new Date();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}/${md} ${hm}`;
};

export const replyAuthorName = (p: Pick<ReplyProps, "author">) => p.author?.name || "名前なし";

/** The reply sticky itself (inside the widget's box). */
export function ReplyBody({ w }: { w: WidgetData }) {
  const ctx = useContext(ReplyViewContext);
  const store = useStore();
  const p = replyProps(w);
  const members = !!store?.membersIds.has(w.id);
  const unread = !!ctx?.readAt && w.createdAt > ctx.readAt && p.author?.id !== ctx.me && !p.deleted;
  const cls = `reply-note${members ? " members" : ""}${unread ? " unread" : ""}${ctx?.flash === w.id ? " flash" : ""}${p.deleted ? " deleted" : ""}`;
  if (p.deleted) return <div className={cls}>(削除された返信)</div>;
  // "↳ ○○ さんへ" deeper than the indent goes; "↳ (消えた部品) への返信" when what it answers is gone
  let head: string | null = null;
  const to = w.reply?.to;
  if (to && store) {
    const target = store.raw.get(to);
    if (!target && !w.reply?.attached) head = "↳ (消えた部品) への返信";
    else if (target?.type === "reply" && store.layout.place.get(w.id)?.deep) head = `↳ ${replyAuthorName(replyProps(target))} さんへ`;
  }
  const assets = ctx?.assetsUrl ?? "";
  return (
    <div className={cls} style={{ background: replyFill(p.color) }}>
      {head && <div className="reply-head">{head}</div>}
      {p.text && (
        <div className="reply-text">
          <MentionText text={p.text} mentions={p.mentions ?? []} />
        </div>
      )}
      {p.images?.length > 0 && (
        <div className="reply-images">
          {p.images.map((h) => (
            <img
              key={h}
              src={`${assets}/assets/${h}/256`}
              alt=""
              draggable={false}
              loading="lazy"
              data-reply-image={`${assets}/assets/${h}/orig`}
              onClick={(e) => (e.stopPropagation(), ctx?.openImage(`${assets}/assets/${h}/orig`))}
            />
          ))}
        </div>
      )}
      {p.link && <ReplyLink link={p.link} assets={assets} />}
      <div className="reply-foot">
        {members && <Ico icon={IconLock} size={12} label="メンバーだけ" />}
        <span className="reply-name">{replyAuthorName(p)}</span>
        <span>· {replyDate(w.createdAt)}</span>
        {p.editedAt && <span>(編集済み)</span>}
      </div>
    </div>
  );
}

function ReplyLink({ link, assets }: { link: NonNullable<ReplyProps["link"]>; assets: string }) {
  if (link.boardId)
    return (
      <a className="reply-board" href={link.url} data-href={link.url} target="_blank" rel="noopener noreferrer nofollow">
        <Ico icon={IconLayoutBoard} size={14} />
        <span>{link.title || link.url}</span>
      </a>
    );
  return (
    <a className="reply-card" href={link.url} data-href={link.url} target="_blank" rel="noopener noreferrer nofollow">
      {link.imageAssetId && <img src={`${assets}/assets/${link.imageAssetId}/256`} alt="" draggable={false} loading="lazy" />}
      <span className="reply-card-title">{link.title || link.url}</span>
      <span className="reply-card-site">{link.siteName || hostOf(link.url)}</span>
    </a>
  );
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

// members of the board, for @mention suggestions and names (logged-in people only)
const memberCache = new Map<string, Promise<Member[]>>();
export function useMembers(boardId: string | undefined, enabled: boolean): Member[] {
  const [list, setList] = useState<Member[]>([]);
  useEffect(() => {
    if (!boardId || !enabled) return;
    let p = memberCache.get(boardId);
    if (!p) {
      p = api.members(boardId).then(
        (r) => r.members,
        () => [],
      );
      memberCache.set(boardId, p);
    }
    let on = true;
    void p.then((l) => on && setList(l));
    return () => {
      on = false;
    };
  }, [boardId, enabled]);
  return list;
}

/** Text with links, and "@name" of each mentioned member highlighted. */
export function MentionText({ text, mentions }: { text: string; mentions: string[] }) {
  const board = useBoard();
  const members = useMembers(board?.boardId, !!board?.user && mentions.length > 0);
  const names = members.filter((m) => mentions.includes(m.id)).map((m) => `@${m.displayName}`);
  if (!names.length) return <LinkedText text={text} />;
  const re = new RegExp(
    `(${names
      .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .sort((a, b) => b.length - a.length)
      .join("|")})`,
    "g",
  );
  return (
    <>
      {text.split(re).map((part, i) =>
        names.includes(part) ? (
          <mark key={i} className="mention">
            {part}
          </mark>
        ) : (
          <LinkedText key={i} text={part} />
        ),
      )}
    </>
  );
}
