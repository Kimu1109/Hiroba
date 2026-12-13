/**
 * Sticky-note replies (M11, D74〜D79).
 *
 * A reply is a widget of its own (type "reply"): reactions, dot votes, arrows,
 * delete and undo work on it as on any widget. `reply.to` is what it answers
 * (a widget or another reply), `reply.root` the first reply of its thread.
 * While `reply.attached`, it sits in a column to the right of what it answers
 * and its stored x/y are not used: the place is computed (layoutReplies), the
 * same way on screen, in public pages and in static exports.
 *
 * Writing a reply and changing what it says go through the server (REST), so
 * nobody can write in someone else's name; the server keeps who wrote what in
 * sticky_replies and checks a reply brought back whole (undo, paste) against it.
 * Replies of a "members only" thread (D78) live in a second document that only
 * members can open (`<board id>:members`).
 */
import { z } from "zod";
import { HUE_IDS, PALETTE } from "./style.ts";
import type { WidgetData, WidgetType } from "./model.ts";

/** Widgets that take replies: the ones with something to say about (D74), and replies themselves. */
export const REPLYABLE_TYPES: readonly WidgetType[] = ["sticky", "text", "shape", "image", "embed", "frame", "todo", "vote", "reply"];

export const REPLY_LIMITS = {
  text: 1000,
  images: 4,
  mentions: 20,
  /** replies in one widget's threads */
  perWidget: 200,
  /** replies per person per minute (guests: perMinuteGuest) */
  perMinute: 10,
  perMinuteGuest: 3,
  /** nesting is unlimited; the indent stops growing here */
  indentDepth: 5,
} as const;

/** Geometry of the reply column (world px). */
export const REPLY_LAYOUT = { width: 200, gap: 16, spacing: 8, indent: 16 } as const;

/** The link of a reply widget to its thread (WidgetData.reply). */
export interface ReplyRef {
  /** what it answers: a widget, or a reply; none for a note placed on the board */
  to?: string;
  /** the first reply of the thread (itself for the first) */
  root: string;
  /** in the column next to what it answers (place computed); false: placed freely at x/y */
  attached: boolean;
  /** the thread was resolved (on the root only) */
  resolvedAt?: number;
}

export interface ReplyLinkCard {
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  /** thumbnail taken in when the reply was written (asset hash) */
  imageAssetId?: string;
  /** a board of this server (D69): shown with its title instead of a card */
  boardId?: string;
  widgetId?: string;
}

export interface ReplyAuthor {
  kind: "user" | "guest" | "imported";
  id?: string;
  /** as it was when written (public pages and exports show it) */
  name: string;
}

/** props of a reply widget. */
export interface ReplyProps {
  text: string;
  /** user ids @mentioned (D47) */
  mentions: string[];
  /** asset hashes */
  images: string[];
  link?: ReplyLinkCard;
  /** one of the 8 hues (D61) */
  color: string;
  author: ReplyAuthor;
  editedAt?: number;
  /** deleted, but replies to it remain: "(削除された返信)" keeps their place */
  deleted?: true;
}

const id = z.string().min(1).max(64);
const hash = z.string().regex(/^[0-9a-f]{64}$/);

export const replyRefSchema = z.object({
  to: id.optional(),
  root: id,
  attached: z.boolean(),
  resolvedAt: z.number().optional(),
});

export const replyLinkSchema = z.object({
  url: z.string().max(2048).refine((u) => /^https?:\/\//i.test(u) || /^\/b\//.test(u), "only http(s) URLs"),
  title: z.string().max(300).optional(),
  description: z.string().max(500).optional(),
  siteName: z.string().max(200).optional(),
  imageAssetId: hash.optional(),
  boardId: id.optional(),
  widgetId: id.optional(),
});

export const replyPropsSchema = z.object({
  text: z.string().max(REPLY_LIMITS.text),
  mentions: z.array(id).max(REPLY_LIMITS.mentions),
  images: z.array(hash).max(REPLY_LIMITS.images),
  link: replyLinkSchema.optional(),
  color: z.enum(HUE_IDS),
  author: z.object({ kind: z.enum(["user", "guest", "imported"]), id: id.optional(), name: z.string().max(100) }),
  editedAt: z.number().optional(),
  deleted: z.literal(true).optional(),
});

export const replyProps = (w: Pick<WidgetData, "props">) => w.props as unknown as ReplyProps;

/** The parts of a reply only the server writes: compared to what the server keeps (sticky_replies). */
export function replyFingerprint(w: Pick<WidgetData, "props" | "reply">): string {
  const p = replyProps(w);
  return stableJson({ text: p.text, mentions: p.mentions, images: p.images, link: p.link, author: p.author, editedAt: p.editedAt, deleted: p.deleted, to: w.reply?.to, root: w.reply?.root });
}

/** Keys of a reply's props that a connection may change (editors: the colour). */
const FREE_PROPS = new Set(["color"]);

/**
 * Over a connection (D74): what may change on an existing reply. Its place,
 * colour, attachment and z-order may; what it says, who wrote it, what it
 * answers and whether it is resolved may not (those go through the server).
 */
export function replyChangeAllowed(before: WidgetData, after: WidgetData): string | null {
  const pb = before.props as Record<string, unknown>;
  const pa = after.props as Record<string, unknown>;
  for (const k of new Set([...Object.keys(pb), ...Object.keys(pa)])) if (!FREE_PROPS.has(k) && stableJson(pb[k]) !== stableJson(pa[k])) return `reply ${k} is written by the server`;
  const rb = before.reply;
  const ra = after.reply;
  if (!rb || !ra || rb.to !== ra.to || rb.root !== ra.root || rb.resolvedAt !== ra.resolvedAt) return "reply thread is written by the server";
  return null;
}

// ---- who may write, and where they show (D75, D79) ----

export interface ReplyPolicy {
  /** replies on this board (the owner may turn them off) */
  enabled: boolean;
  /** keep replies off public pages, exports and the screens of people who are not members */
  hideInPublic: boolean;
  /** logged-in visitors who are not members take part like participants (D79); off: like guests */
  visitorsAsParticipants: boolean;
}

export const DEFAULT_REPLY_POLICY: ReplyPolicy = { enabled: true, hideInPublic: false, visitorsAsParticipants: false };

export const replyPolicySchema = z.object({ enabled: z.boolean(), hideInPublic: z.boolean(), visitorsAsParticipants: z.boolean() });

export function readReplyPolicy(raw: unknown): ReplyPolicy {
  const p = replyPolicySchema.partial().safeParse(raw ?? {});
  return { ...DEFAULT_REPLY_POLICY, ...(p.success ? p.data : {}) };
}

// ---- threads ----

/** The documents replies live in: the board, or members only (D78). */
export type ReplyScope = "board" | "members";

/** The name of a board's members-only document (D78). */
export const membersDocName = (boardId: string) => `${boardId}:members`;
/** "<board>:members" → the board id; a board's own document → null. */
export const boardOfMembersDoc = (name: string) => (name.endsWith(":members") ? name.slice(0, -":members".length) : null);

/** The widget a thread hangs on: follow `to` through replies; undefined for a note on the board. */
export function threadTarget(widgets: { get(id: string): WidgetData | undefined }, w: WidgetData): string | undefined {
  let cur: WidgetData | undefined = w;
  for (let i = 0; i < 1000 && cur?.type === "reply"; i++) {
    const to: string | undefined = cur.reply?.to;
    if (!to) return undefined;
    const next = widgets.get(to);
    if (!next) return to;
    cur = next;
  }
  return cur?.id;
}

/**
 * What deleting a reply does (D74): a reply with replies of its own stays as a
 * "(削除された返信)" placeholder; one without goes, and so do placeholders
 * above it that are left with nothing under them.
 */
export function planReplyDelete(replies: Map<string, WidgetData>, rid: string): { remove: string[]; tombstone: string | null } {
  const has = (p: string, gone: Set<string>) => [...replies.values()].some((r) => r.reply?.to === p && !gone.has(r.id));
  if (has(rid, new Set())) return { remove: [], tombstone: rid };
  const gone = new Set([rid]);
  let p = replies.get(rid)?.reply?.to;
  while (p && replies.get(p) && replyProps(replies.get(p)!).deleted && !has(p, gone)) {
    gone.add(p);
    p = replies.get(p)!.reply?.to;
  }
  return { remove: [...gone], tombstone: null };
}

// ---- the column (layout) ----

/** A reply's colour as a fill. */
export const replyFill = (c: string | undefined) => (PALETTE.find((p) => p.id === c) ?? PALETTE[0]!).light;

/**
 * The height of a reply sticky, from what it holds (the same everywhere, so
 * the column can be laid out without measuring): text lines, a row of images,
 * a link card, and the name line.
 */
export function replyHeight(w: Pick<WidgetData, "props">, opts: { header?: boolean } = {}): number {
  const p = replyProps(w);
  if (p.deleted) return 40;
  const perLine = 15; // full-width characters per line at 13px in 176px
  let lines = 0;
  for (const line of (p.text ?? "").split("\n")) {
    let units = 0;
    for (const ch of line) units += ch.charCodeAt(0) < 0x2e80 ? 0.55 : 1;
    lines += Math.max(1, Math.ceil(units / perLine));
  }
  if (!p.text) lines = 0;
  let h = 12 + lines * 19 + 22; // padding, text, name line
  if (p.images?.length) h += 66;
  if (p.link) h += p.link.boardId ? 30 : p.link.imageAssetId ? 128 : 66;
  if (opts.header) h += 18;
  return Math.max(56, Math.min(h, 640));
}

/** Per-anchor display choice: auto (3 or fewer: all; more: the newest 2 threads), open, closed. */
export type ReplyFold = "auto" | "open" | "closed";

export interface ReplyColumn {
  /** the widget (or detached reply) the column hangs on */
  anchor: string;
  /** replies attached to it, all of them (for the badge) */
  count: number;
  /** of those, shown now */
  shown: string[];
  /** replies hidden by folding (not counting resolved threads) */
  hidden: number;
  /** resolved threads folded away */
  resolved: number;
  x: number;
  y: number;
  /** where the column ends (the composer opens there) */
  bottom: number;
}

export interface ReplyLayout {
  /** attached replies' computed boxes (and the depth beyond the indent, for "↳ ○○ さんへ") */
  place: Map<string, { x: number; y: number; w: number; h: number; deep: boolean }>;
  /** attached replies not shown: folded, or what they answer is gone */
  hidden: Set<string>;
  columns: Map<string, ReplyColumn>;
}

/**
 * Lay out the attached replies of a board (D74): each column to the right of
 * its anchor, oldest thread first, a reply's replies under it one step to the
 * right (up to 5 steps). `extra` holds replies from the members' document.
 */
export function layoutReplies(
  get: (id: string) => WidgetData | undefined,
  replyWidgets: Iterable<WidgetData>,
  fold: (anchor: string) => ReplyFold = () => "auto",
): ReplyLayout {
  const replies = [...replyWidgets];
  const all = { get } as const;
  const place: ReplyLayout["place"] = new Map();
  const hidden = new Set<string>();
  const columns = new Map<string, ReplyColumn>();
  // children by what they answer (only attached replies hang in a column)
  const kids = new Map<string, WidgetData[]>();
  for (const r of replies) {
    if (!r.reply?.attached || !r.reply.to) continue;
    (kids.get(r.reply.to) ?? kids.set(r.reply.to, []).get(r.reply.to)!).push(r);
  }
  const byAge = (a: WidgetData, b: WidgetData) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
  for (const list of kids.values()) list.sort(byAge);
  // anchors: widgets (and detached replies) that attached replies answer
  for (const [anchorId, top] of kids) {
    const anchor = all.get(anchorId);
    if (anchor?.type === "reply" && anchor.reply?.attached) continue; // part of another column
    // every reply hanging here, in reading order, with its depth
    const order: { w: WidgetData; depth: number; thread: string }[] = [];
    const seen = new Set<string>();
    const walk = (list: WidgetData[], depth: number, thread: string | null) => {
      for (const r of list) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const t = thread ?? r.id;
        order.push({ w: r, depth, thread: t });
        walk(kids.get(r.id) ?? [], depth + 1, t);
      }
    };
    walk(top, 0, null);
    if (!anchor) {
      // what they answer is gone (deleted, maybe undone soon): hide them
      for (const o of order) hidden.add(o.w.id);
      continue;
    }
    const threads = [...new Set(order.map((o) => o.thread))];
    const resolvedThreads = new Set(threads.filter((t) => all.get(t)?.reply?.resolvedAt));
    const live = order.filter((o) => !replyProps(o.w).deleted);
    const f = fold(anchorId);
    let showThreads: Set<string>;
    if (f === "closed") showThreads = new Set();
    else if (f === "open") showThreads = new Set(threads);
    else {
      const open = threads.filter((t) => !resolvedThreads.has(t));
      const openCount = order.filter((o) => open.includes(o.thread)).length;
      showThreads = new Set(openCount <= 3 ? open : open.slice(-2));
    }
    const x0 = anchor.x + anchor.w + REPLY_LAYOUT.gap;
    let y = anchor.y;
    const shown: string[] = [];
    let hiddenCount = 0;
    let resolvedCount = 0;
    for (const o of order) {
      if (!showThreads.has(o.thread)) {
        hidden.add(o.w.id);
        if (resolvedThreads.has(o.thread) && f !== "closed") resolvedCount++;
        else hiddenCount++;
        continue;
      }
      const deep = o.depth > REPLY_LIMITS.indentDepth;
      const h = replyHeight(o.w, { header: deep });
      const x = x0 + Math.min(o.depth, REPLY_LIMITS.indentDepth) * REPLY_LAYOUT.indent;
      place.set(o.w.id, { x, y, w: REPLY_LAYOUT.width, h, deep });
      shown.push(o.w.id);
      y += h + REPLY_LAYOUT.spacing;
    }
    columns.set(anchorId, { anchor: anchorId, count: live.length, shown, hidden: hiddenCount, resolved: resolvedCount, x: x0, y: anchor.y, bottom: y });
  }
  return { place, hidden, columns };
}

/** Widgets with attached replies moved to their computed place (static export, public pages). */
export function withReplyPlaces(widgets: Map<string, WidgetData>): Map<string, WidgetData> {
  const lay = layoutReplies((id) => widgets.get(id), [...widgets.values()].filter((w) => w.type === "reply"));
  const out = new Map<string, WidgetData>();
  for (const [k, w] of widgets) {
    if (lay.hidden.has(k)) continue;
    const p = lay.place.get(k);
    out.set(k, p ? { ...w, x: p.x, y: p.y, w: p.w, h: p.h } : w);
  }
  return out;
}

/** Leave out replies (public pages and exports when the board hides them). */
export function withoutReplies(widgets: Map<string, WidgetData>): Map<string, WidgetData> {
  const out = new Map<string, WidgetData>();
  for (const [k, w] of widgets) if (w.type !== "reply") out.set(k, w);
  return out;
}

/** JSON with object keys sorted (the same value always gives the same string). */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** The first web address in a text (the one that becomes a link card, D76). */
export function firstUrl(text: string): string | null {
  return /https?:\/\/[^\s<>"'`、。「」（）]+/i.exec(text)?.[0].replace(/[.,;:!?)\]]+$/, "") ?? null;
}

/** A short plain-text excerpt of what a widget says (notification texts). */
export function widgetExcerpt(w: Pick<WidgetData, "type" | "text" | "rich" | "props">, max = 40): string {
  let t = "";
  if (w.type === "reply") t = replyProps(w).text ?? "";
  else if (w.text) t = w.text;
  else if (w.rich) t = w.rich.replace(/<[^>]*>/g, " ");
  else if (w.type === "frame" || w.type === "todo") t = String(w.props.title ?? "");
  else if (w.type === "vote") t = String(w.props.question ?? "");
  else if (w.type === "image") t = String(w.props.alt ?? "");
  else if (w.type === "embed") t = String(w.props.url ?? "");
  t = t.replace(/\s+/g, " ").trim();
  if (!t) t = ({ sticky: "付箋", text: "テキスト", shape: "図形", frame: "フレーム", todo: "チェックリスト", vote: "投票", embed: "埋め込み", image: "画像", reply: "返信" } as Record<string, string>)[w.type] ?? "部品";
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
