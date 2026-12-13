/**
 * Sticky-note replies (M11, D74〜D79).
 *
 * A reply is a widget of type "reply", but writing one and changing what it
 * says go through here: the server decides who wrote it (from the login or the
 * guest cookie), writes it into the document with a direct connection, keeps
 * a row in sticky_replies (author, fingerprint of what it wrote) and sends the
 * notifications. Members-only threads (D78) go into the board's members'
 * document, which only members can open.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { z } from "zod";
import {
  createWidgetMap,
  docFromState,
  firstUrl,
  getWidgetsMap,
  HUE_IDS,
  parseBoardUrl,
  planReplyDelete,
  REPLY_LAYOUT,
  REPLY_LIMITS,
  REPLYABLE_TYPES,
  replyFingerprint,
  replyHeight,
  replyProps,
  threadTarget,
  widgetExcerpt,
  widgetToJSON,
  zBetween,
  type ReplyLinkCard,
  type ReplyProps,
  type ReplyScope,
  type WidgetData,
} from "@hiroba/shared";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import type { Secrets } from "../secrets.ts";
import { atLeast, boardAccess, mayParticipate, policyOf, replyPolicyOf, type Access } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";
import { LinkPreviews, normaliseUrl, previewId } from "../linkpreview.ts";
import { ingestImage } from "./assets.ts";

const boardParam = z.object({ id: z.string().min(1).max(64) });
const replyParam = boardParam.extend({ replyId: z.string().min(1).max(64) });
const widgetParam = boardParam.extend({ widgetId: z.string().min(1).max(64) });
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const coord = z.number().finite().min(-1e7).max(1e7);
const idRe = /^[A-Za-z0-9_-]{1,64}$/;

interface Writer {
  a: Access;
  kind: "user" | "guest";
  id: string;
  name: string;
  key: string;
}

type Located = { w: WidgetData; scope: ReplyScope };

export type RepliesService = ReturnType<typeof replyRoutes>;

export function replyRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets, config: Config) {
  const previews = new LinkPreviews(db, config.dataDir, config.allowPrivateFetch === true);
  const perMinute = new RateLimiter(REPLY_LIMITS.perMinute, 60_000);
  const perMinuteGuest = new RateLimiter(REPLY_LIMITS.perMinuteGuest, 60_000);
  const editing = new RateLimiter(60, 60_000);
  const uploading = new RateLimiter(30, 10 * 60_000);

  async function view(req: FastifyRequest, boardId: string): Promise<Access> {
    const a = await boardAccess(db, boardId, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    return a!;
  }

  /** The person writing; refuses those who may not (D75・D79). */
  async function writer(req: FastifyRequest, boardId: string): Promise<Writer> {
    const a = await view(req, boardId);
    if (!mayParticipate(a, "reply", !!req.user)) {
      if (a.member && a.role === "viewer") fail(403, "forbidden", "閲覧者は返信を読むだけです");
      fail(403, "forbidden", "このボードでは返信を書けません");
    }
    // a guest identity counts on public-edit boards; elsewhere a login is needed
    const guest = !req.user && a.role === "guest" ? req.guest : null;
    if (!req.user && !guest) fail(401, "login_required", "ログインすると返信できます");
    if (await sync.isBanned(boardId, { userId: req.user?.id ?? null, guestId: guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })) fail(403, "banned", "このボードには書き込めません");
    return req.user
      ? { a, kind: "user", id: req.user.id, name: req.user.displayName, key: `u:${req.user.id}` }
      : { a, kind: "guest", id: guest!.id, name: guest!.displayName, key: `g:${guest!.id}` };
  }

  /** Images on replies (D76): members, and visitors taking part as participants; guests when they may upload. */
  const mayAttach = (w: Writer, req: FastifyRequest) => w.a.member || (!!req.user && replyPolicyOf(w.a.board).visitorsAsParticipants) || policyOf(w.a.board).guestPolicy.canUploadImage;

  /** A widget of either document; the members' one only for members. */
  async function locate(boardId: string, id: string, member: boolean): Promise<Located | null> {
    const main = await sync.readWidget(boardId, id, { members: false });
    if (main) return { w: main, scope: "board" };
    if (!member) return null;
    const m = getWidgetsMap(await sync.membersDoc(boardId)).get(id);
    return m instanceof Y.Map ? { w: widgetToJSON(id, m), scope: "members" } : null;
  }

  /** Every widget of both documents (for thread lookups). */
  async function allWidgets(boardId: string, member: boolean) {
    const out = new Map<string, WidgetData>();
    const scope = new Map<string, ReplyScope>();
    const read = (doc: Y.Doc, s: ReplyScope) =>
      getWidgetsMap(doc).forEach((m, id) => {
        if (m instanceof Y.Map) {
          out.set(id, widgetToJSON(id, m));
          scope.set(id, s);
        }
      });
    read(sync.hocuspocus.documents.get(boardId) ?? docFromState(await sync.currentState(boardId)), "board");
    if (member) read(await sync.membersDoc(boardId), "members");
    return { widgets: out, scope };
  }

  async function replyOf(boardId: string, id: string, member: boolean): Promise<Located> {
    const r = await locate(boardId, id, member);
    if (!r || r.w.type !== "reply") fail(404, "not_found", "返信が見つかりません");
    return r!;
  }

  const isAuthor = (w: WidgetData, req: FastifyRequest) => {
    const au = replyProps(w).author;
    return (au.kind === "user" && !!req.user && au.id === req.user.id) || (au.kind === "guest" && !req.user && !!req.guest && au.id === req.guest.id);
  };

  // ---- link cards (D76) ----

  async function linkCard(raw: string, userId: string | null): Promise<ReplyLinkCard | undefined> {
    // a board of this server (D69): its title, if the writer can see it
    const abs = raw.startsWith(config.publicUrl + "/") || raw.startsWith("/");
    const b = abs ? parseBoardUrl(raw, config.basePath) : null;
    if (b) {
      const row = b.boardId
        ? await db.one<{ id: string }>("SELECT id FROM boards WHERE id = $1 AND deleted_at IS NULL", [b.boardId])
        : await db.one<{ id: string }>("SELECT id FROM boards WHERE slug = $1 AND deleted_at IS NULL", [b.slug]);
      const a = row && (await boardAccess(db, row.id, userId));
      if (row && a) return { url: `/b/${row.id}${b.widgetId ? `#w=${b.widgetId}` : ""}`, boardId: row.id, ...(b.widgetId ? { widgetId: b.widgetId } : {}), title: a.board.title };
    }
    const url = normaliseUrl(raw);
    if (!url) return undefined;
    const pv = (await previews.cached(url)) ?? (await previews.fetch(url).catch(() => null));
    const card: ReplyLinkCard = { url };
    if (pv?.ok) {
      if (pv.title) card.title = pv.title.slice(0, 300);
      if (pv.description) card.description = pv.description.slice(0, 500);
      if (pv.siteName) card.siteName = pv.siteName.slice(0, 200);
      if (pv.image) {
        // taken in as an asset, so the card keeps its picture (the preview cache expires)
        const buf = await readFile(join(previews.dir, `${previewId(url)}.webp`)).catch(() => null);
        if (buf) {
          const img = await ingestImage(db, config, buf, userId).catch(() => null);
          if (img) card.imageAssetId = img.hash;
        }
      }
    } else {
      card.siteName = new URL(url).hostname;
    }
    return card;
  }

  /** Images must be on this board's assets (uploaded for it). */
  async function checkImages(boardId: string, images: string[]) {
    if (!images.length) return;
    const rows = await db.query<{ hash: string }>("SELECT hash FROM board_assets WHERE board_id = $1 AND hash = ANY($2)", [boardId, images]);
    if (rows.length !== new Set(images).size) fail(400, "invalid_input", "画像が見つかりません。もう一度添付してください");
  }

  /** Mentioned users who can see the reply (members for members-only threads), not disabled. */
  async function mentionable(boardId: string, ids: string[], scope: ReplyScope) {
    const out: string[] = [];
    for (const uid of new Set(ids)) {
      const a = await boardAccess(db, boardId, uid);
      if (!a || (scope === "members" && !a.member)) continue;
      const u = await db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [uid]);
      if (u && !u.disabled_at) out.push(uid);
    }
    return out;
  }

  // ---- notifications (D77) ----

  async function notify(boardId: string, scope: ReplyScope, w: WidgetData, all: Map<string, WidgetData>, writer: { kind: string; id: string; name: string }) {
    const p = replyProps(w);
    const target = threadTarget(all, w);
    const targetW = target ? all.get(target) : undefined;
    const reasons = new Map<string, "sticky_mention" | "sticky_parent" | "sticky_target" | "sticky_watch">();
    const order = { sticky_mention: 0, sticky_parent: 1, sticky_target: 2, sticky_watch: 3 } as const;
    const add = (uid: string | undefined, why: keyof typeof order) => {
      if (!uid) return;
      const cur = reasons.get(uid);
      if (!cur || order[why] < order[cur]) reasons.set(uid, why);
    };
    for (const uid of p.mentions) add(uid, "sticky_mention");
    const parent = w.reply?.to ? all.get(w.reply.to) : undefined;
    if (parent?.type === "reply" && replyProps(parent).author.kind === "user") add(replyProps(parent).author.id, "sticky_parent");
    if (targetW && targetW.type !== "reply") add(targetW.createdBy, "sticky_target");
    if (target) {
      const watches = await db.query<{ user_id: string; mode: "watch" | "mute" }>("SELECT user_id, mode FROM widget_watches WHERE board_id = $1 AND widget_id = $2", [boardId, target]);
      for (const r of watches) if (r.mode === "watch") add(r.user_id, "sticky_watch");
      // muted: no notice as the creator, a reply's author or a watcher (a mention still reaches them)
      for (const r of watches) if (r.mode === "mute" && reasons.get(r.user_id) !== "sticky_mention") reasons.delete(r.user_id);
    }
    if (writer.kind === "user") reasons.delete(writer.id);
    const subject = targetW ? widgetExcerpt(targetW, 40) : "";
    const excerpt = p.text.replace(/\s+/g, " ").slice(0, 140);
    for (const [uid, kind] of reasons) {
      const a = await boardAccess(db, boardId, uid);
      if (!a || (scope === "members" && !a.member)) continue; // only people who can see the reply
      const u = await db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [uid]);
      if (!u || u.disabled_at) continue;
      await db.query(
        "INSERT INTO notifications (id, user_id, kind, board_id, thread_id, comment_id, actor_name, excerpt, subject) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [newId(), uid, kind, boardId, target ?? w.reply?.root ?? w.id, w.id, writer.name, excerpt, subject],
      );
    }
  }

  const rowFor = (boardId: string, w: WidgetData, scope: ReplyScope, target: string | undefined, ipHash: string) =>
    db.query(
      `INSERT INTO sticky_replies (id, board_id, widget_id, to_id, root_id, scope, author_kind, author_id, author_name, ip_hash, fingerprint)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [w.id, boardId, target ?? null, w.reply?.to ?? null, w.reply!.root, scope, replyProps(w).author.kind, replyProps(w).author.id ?? null, replyProps(w).author.name, ipHash, replyFingerprint(w)],
    );

  /** Write a new reply widget into its document. */
  async function insertReply(boardId: string, scope: ReplyScope, data: Omit<WidgetData, "id" | "z">, id: string) {
    let created: WidgetData | null = null;
    await sync.transactOn(boardId, scope, (doc) => {
      const widgets = getWidgetsMap(doc);
      let maxZ: string | undefined;
      widgets.forEach((m) => {
        const z = m instanceof Y.Map ? (m.get("z") as string | undefined) : undefined;
        if (z && (!maxZ || z > maxZ)) maxZ = z;
      });
      const full = { ...data, z: zBetween(maxZ, undefined) };
      widgets.set(id, createWidgetMap(full));
      created = { ...full, id };
    });
    return created! as WidgetData;
  }

  /** Change one reply widget's keys (props merged) on the server. */
  async function patchReply(boardId: string, scope: ReplyScope, id: string, fn: (w: WidgetData) => Partial<WidgetData>) {
    let after: WidgetData | null = null;
    await sync.transactOn(boardId, scope, (doc) => {
      const m = getWidgetsMap(doc).get(id);
      if (!(m instanceof Y.Map)) return;
      const patch = fn(widgetToJSON(id, m));
      for (const [k, v] of Object.entries(patch)) m.set(k, v);
      after = widgetToJSON(id, m);
    });
    return after as WidgetData | null;
  }

  // ---- create ----

  const createBody = z.object({
    to: z.string().regex(idRe).optional(),
    scope: z.enum(["board", "members"]).optional(),
    text: z.string().max(REPLY_LIMITS.text).default(""),
    mentions: z.array(z.string().min(1).max(64)).max(REPLY_LIMITS.mentions).default([]),
    images: z.array(hash).max(REPLY_LIMITS.images).default([]),
    /** the address to show as a card (null: none, even if the text has one) */
    link: z.string().max(2048).nullable().optional(),
    color: z.enum(HUE_IDS).default("yellow"),
    /** a note placed on the board (no `to`) */
    x: coord.optional(),
    y: coord.optional(),
  });

  app.post("/api/boards/:id/replies", async (req) => {
    const { id } = parse(boardParam, req.params);
    const b = parse(createBody, req.body);
    const w = await writer(req, id);
    const text = b.text.replace(/\r\n/g, "\n").trim();
    if (!text && !b.images.length && !b.link) fail(400, "empty", "本文か画像を入れてください");
    if (b.images.length && !mayAttach(w, req)) fail(403, "forbidden", "このボードではゲストは画像を付けられません");
    const limiter = w.kind === "guest" ? perMinuteGuest : perMinute;
    if (!limiter.take(w.key)) fail(429, "too_many", "返信が多すぎます。少し待ってください");
    await checkImages(id, b.images);

    // where it goes: a reply to a reply joins that thread (and its document)
    let scope: ReplyScope = w.a.member && b.scope === "members" ? "members" : "board";
    let root: string;
    let target: string | undefined;
    const replyId = newId();
    const { widgets: all } = await allWidgets(id, w.a.member);
    if (b.to) {
      const to = await locate(id, b.to, w.a.member);
      if (!to) fail(404, "not_found", "返信先が見つかりません");
      if (!REPLYABLE_TYPES.includes(to!.w.type)) fail(400, "invalid_input", "この部品には返信できません");
      if (to!.w.type === "reply") {
        scope = to!.scope;
        root = to!.w.reply!.root;
        target = threadTarget(all, to!.w);
      } else {
        root = replyId;
        target = to!.w.id;
      }
      if (target) {
        const n = await db.one<{ n: string }>("SELECT count(*)::text AS n FROM sticky_replies WHERE board_id = $1 AND widget_id = $2 AND deleted_at IS NULL", [id, target]);
        if (Number(n?.n ?? 0) >= REPLY_LIMITS.perWidget) fail(409, "too_many_replies", `1 つの部品への返信は ${REPLY_LIMITS.perWidget} 件までです`);
      }
    } else {
      if (b.x === undefined || b.y === undefined) fail(400, "invalid_input", "メモを置く場所がありません");
      root = replyId;
    }
    const mentions = await mentionable(id, b.mentions, scope);
    const linkUrl = b.link === null ? null : (b.link ?? firstUrl(text));
    const link = linkUrl ? await linkCard(linkUrl, req.user?.id ?? null) : undefined;
    const props: ReplyProps = {
      text,
      mentions,
      images: b.images,
      ...(link ? { link } : {}),
      color: b.color,
      author: { kind: w.kind, id: w.id, name: w.name },
    };
    const anchor = b.to ? all.get(b.to) : undefined;
    const now = Date.now();
    const created = await insertReply(
      id,
      scope,
      {
        type: "reply",
        x: anchor ? anchor.x + anchor.w + REPLY_LAYOUT.gap : b.x!,
        y: anchor ? anchor.y : b.y!,
        w: REPLY_LAYOUT.width,
        h: replyHeight({ props: props as unknown as Record<string, unknown> }),
        rotation: 0,
        locked: false,
        style: {},
        props: props as unknown as Record<string, unknown>,
        reply: { ...(b.to ? { to: b.to } : {}), root: root!, attached: !!b.to },
        v: 1,
        createdBy: w.id,
        createdAt: now,
        updatedBy: w.id,
        updatedAt: now,
      },
      replyId,
    );
    await rowFor(id, created, scope, target, secrets.ipHash(req.ip));
    sync.noteReply(id, replyId, { fp: replyFingerprint(created), scope });
    // a new reply reopens a resolved thread
    if (root! !== replyId) {
      const r = all.get(root!);
      if (r?.reply?.resolvedAt)
        await patchReply(id, scope, root!, (x) => {
          const { resolvedAt: _, ...rest } = x.reply!;
          return { reply: rest };
        });
    }
    all.set(replyId, created);
    await notify(id, scope, created, all, w).catch((e) => req.log.warn(e));
    return { reply: { id: replyId, scope } };
  });

  // ---- paste with what it answers (D74): copies keep their author ----

  app.post("/api/boards/:id/replies/copy", async (req) => {
    const { id } = parse(boardParam, req.params);
    const b = parse(
      z.object({
        from: z.string().min(1).max(64),
        items: z
          .array(z.object({ source: z.string().regex(idRe), id: z.string().regex(idRe), to: z.string().regex(idRe), x: coord.optional(), y: coord.optional(), attached: z.boolean().default(true) }))
          .min(1)
          .max(REPLY_LIMITS.perWidget),
      }),
      req.body,
    );
    const a = await view(req, id);
    if (!req.user || !atLeast(a.role, "editor")) fail(403, "forbidden", "貼り付けられるのは編集者以上です");
    const src = await boardAccess(db, b.from, req.user!.id);
    if (!src) fail(403, "forbidden", "元のボードを見られません");
    const { widgets: here } = await allWidgets(id, true);
    const { widgets: there, scope: srcScope } = await allWidgets(b.from, src!.member);
    const mapped = new Map(b.items.map((i) => [i.source, i.id]));
    const out: { id: string; scope: ReplyScope }[] = [];
    for (const it of b.items) {
      const s = there.get(it.source);
      if (!s || s.type !== "reply" || here.has(it.id)) continue;
      if (!here.has(it.to)) continue; // what it answers was not pasted
      const scope = srcScope.get(it.source)!;
      const root = mapped.get(s.reply!.root) ?? it.id;
      const now = Date.now();
      const props = { ...replyProps(s) };
      const created = await insertReply(
        id,
        scope,
        {
          ...s,
          x: it.x ?? s.x,
          y: it.y ?? s.y,
          props: props as unknown as Record<string, unknown>,
          reply: { to: it.to, root, attached: it.attached },
          locked: false,
          v: 1,
          createdAt: s.createdAt,
          updatedAt: now,
        },
        it.id,
      );
      await db.query(
        `INSERT INTO board_assets (board_id, hash) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [id, [...props.images, ...(props.link?.imageAssetId ? [props.link.imageAssetId] : [])]],
      );
      here.set(it.id, created);
      await rowFor(id, created, scope, threadTarget(here, created), "");
      sync.noteReply(id, it.id, { fp: replyFingerprint(created), scope });
      out.push({ id: it.id, scope });
    }
    return { replies: out };
  });

  // ---- change ----

  app.patch("/api/boards/:id/replies/:replyId", async (req) => {
    const { id, replyId } = parse(replyParam, req.params);
    const b = parse(
      z.object({
        text: z.string().max(REPLY_LIMITS.text).optional(),
        mentions: z.array(z.string().min(1).max(64)).max(REPLY_LIMITS.mentions).optional(),
        images: z.array(hash).max(REPLY_LIMITS.images).optional(),
        link: z.string().max(2048).nullable().optional(),
        color: z.enum(HUE_IDS).optional(),
        attached: z.boolean().optional(),
        x: coord.optional(),
        y: coord.optional(),
      }),
      req.body,
    );
    const a = await view(req, id);
    if (!req.user && !req.guest) fail(401, "login_required");
    if (!editing.take(req.user ? `u:${req.user.id}` : `g:${req.guest!.id}`)) fail(429, "too_many", "操作が多すぎます。少し待ってください");
    const r = await replyOf(id, replyId, a.member);
    const mine = isAuthor(r.w, req);
    const editor = !!req.user && atLeast(a.role, "editor");
    const reword = b.text !== undefined || b.mentions !== undefined || b.images !== undefined || b.link !== undefined;
    if (reword && !mine) fail(403, "forbidden", "本文を直せるのは書いた本人だけです");
    if (!mine && !editor) fail(403, "forbidden", "この返信を変える権限がありません");
    if (replyProps(r.w).deleted) fail(409, "deleted", "削除された返信です");
    if (b.attached === true && !r.w.reply?.to) fail(400, "invalid_input", "場所に置いたメモは列に戻せません");
    if (b.images) await checkImages(id, b.images);
    const p = replyProps(r.w);
    let next: ReplyProps = { ...p };
    if (reword) {
      const text = (b.text ?? p.text).replace(/\r\n/g, "\n").trim();
      const images = b.images ?? p.images;
      const linkUrl = b.link === undefined ? (p.link?.url ?? null) : b.link;
      if (!text && !images.length && !linkUrl) fail(400, "empty", "本文か画像を入れてください");
      const link = linkUrl === p.link?.url ? p.link : linkUrl ? await linkCard(linkUrl, req.user?.id ?? null) : undefined;
      next = { ...p, text, images, mentions: b.mentions ? await mentionable(id, b.mentions, r.scope) : p.mentions, editedAt: Date.now() };
      if (link) next.link = link;
      else delete next.link;
    }
    if (b.color) next.color = b.color;
    const after = await patchReply(id, r.scope, replyId, (w) => ({
      props: next as unknown as Record<string, unknown>,
      ...(reword ? { h: replyHeight({ props: next as unknown as Record<string, unknown> }) } : {}),
      ...(b.attached !== undefined ? { reply: { ...w.reply!, attached: b.attached } } : {}),
      ...(b.x !== undefined ? { x: b.x } : {}),
      ...(b.y !== undefined ? { y: b.y } : {}),
      updatedAt: Date.now(),
    }));
    if (!after) fail(404, "not_found");
    if (reword) {
      await db.query("UPDATE sticky_replies SET fingerprint = $3, edited_at = now() WHERE board_id = $1 AND id = $2", [id, replyId, replyFingerprint(after!)]);
      sync.noteReply(id, replyId, { fp: replyFingerprint(after!), scope: r.scope });
    }
    return { ok: true };
  });

  // ---- delete (D74): placeholders keep replies to a deleted reply in place ----

  /** Remove replies (and tidy up placeholders); returns how many went. */
  async function removeReplies(boardId: string, scope: ReplyScope, ids: string[]) {
    let removed = 0;
    const doc = scope === "members" ? await sync.membersDoc(boardId) : null;
    const read = async () => {
      const m = new Map<string, WidgetData>();
      const d = doc ?? (sync.hocuspocus.documents.get(boardId) ?? docFromState(await sync.currentState(boardId)));
      getWidgetsMap(d).forEach((x, k) => x instanceof Y.Map && x.get("type") === "reply" && m.set(k, widgetToJSON(k, x)));
      return m;
    };
    for (const rid of ids) {
      const replies = await read();
      if (!replies.has(rid)) continue;
      const plan = planReplyDelete(replies, rid);
      let tomb: WidgetData | null = null;
      await sync.transactOn(boardId, scope, (d) => {
        const widgets = getWidgetsMap(d);
        for (const g of plan.remove) widgets.delete(g);
        if (plan.tombstone) {
          const m = widgets.get(plan.tombstone);
          if (m instanceof Y.Map) {
            const p = replyProps(widgetToJSON(plan.tombstone, m));
            const props: ReplyProps = { text: "", mentions: [], images: [], color: p.color, author: p.author, deleted: true };
            m.set("props", props);
            m.set("h", replyHeight({ props: props as unknown as Record<string, unknown> }));
            tomb = widgetToJSON(plan.tombstone, m);
          }
        }
      });
      if (plan.remove.length) {
        await db.query("UPDATE sticky_replies SET deleted_at = now() WHERE board_id = $1 AND id = ANY($2) AND deleted_at IS NULL", [boardId, plan.remove]);
        plan.remove.forEach((g) => sync.noteReply(boardId, g, null));
        removed += plan.remove.length;
      }
      if (tomb) {
        await db.query("UPDATE sticky_replies SET fingerprint = $3 WHERE board_id = $1 AND id = $2", [boardId, rid, replyFingerprint(tomb)]);
        sync.noteReply(boardId, rid, { fp: replyFingerprint(tomb), scope });
        removed++;
      }
    }
    return removed;
  }

  app.delete("/api/boards/:id/replies/:replyId", async (req) => {
    const { id, replyId } = parse(replyParam, req.params);
    const a = await view(req, id);
    if (!req.user && !req.guest) fail(401, "login_required");
    const r = await replyOf(id, replyId, a.member);
    const may = isAuthor(r.w, req) || (!!req.user && (atLeast(a.role, "editor") || req.user.isAdmin));
    if (!may) fail(403, "forbidden", "消せるのは書いた本人と編集者以上です");
    await removeReplies(id, r.scope, [replyId]);
    return { ok: true };
  });

  /** Moderation (§3.6): everything one person replied on a board (since a time). */
  async function removeByAuthor(boardId: string, kind: "user" | "guest", authorId: string, since?: Date) {
    const rows = await db.query<{ id: string; scope: ReplyScope }>(
      "SELECT id, scope FROM sticky_replies WHERE board_id = $1 AND author_kind = $2 AND author_id = $3 AND deleted_at IS NULL AND created_at >= $4 ORDER BY created_at DESC",
      [boardId, kind, authorId, since ?? new Date(0)],
    );
    let n = 0;
    for (const scope of ["board", "members"] as const) n += await removeReplies(boardId, scope, rows.filter((r) => r.scope === scope).map((r) => r.id));
    return n;
  }

  // ---- resolve (D78) ----

  const resolve = async (req: FastifyRequest, on: boolean) => {
    const { id, replyId } = parse(replyParam, req.params);
    const a = await view(req, id);
    if (!req.user && !req.guest) fail(401, "login_required");
    const r = await replyOf(id, replyId, a.member);
    const root = r.w.reply!.root;
    const wrote = await db.one(
      "SELECT 1 FROM sticky_replies WHERE board_id = $1 AND root_id = $2 AND author_kind = $3 AND author_id = $4 AND deleted_at IS NULL LIMIT 1",
      [id, root, req.user ? "user" : "guest", req.user?.id ?? req.guest!.id],
    );
    if (!wrote && !(req.user && atLeast(a.role, "editor"))) fail(403, "forbidden", "解決できるのはスレッドで書いた人と編集者以上です");
    const after = await patchReply(id, r.scope, root, (w) => {
      const { resolvedAt: _, ...rest } = w.reply!;
      return { reply: on ? { ...rest, resolvedAt: Date.now() } : rest };
    });
    if (!after) fail(404, "not_found");
    return { ok: true };
  };
  app.put("/api/boards/:id/replies/:replyId/resolve", (req) => resolve(req, true));
  app.delete("/api/boards/:id/replies/:replyId/resolve", (req) => resolve(req, false));

  // ---- images (D76) ----

  app.post("/api/boards/:id/reply-images", async (req) => {
    const { id } = parse(boardParam, req.params);
    const w = await writer(req, id);
    if (!mayAttach(w, req)) fail(403, "forbidden", "このボードではゲストは画像を付けられません");
    if (!uploading.take(w.key)) fail(429, "too_many", "画像が多すぎます。少し待ってください");
    const file = await req.file();
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", `画像は ${config.maxUploadMb}MB までです`));
    const img = await ingestImage(db, config, buf, req.user?.id ?? null);
    await db.query("INSERT INTO board_assets (board_id, hash) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, img.hash]);
    return { image: { hash: img.hash, width: img.width, height: img.height } };
  });

  // ---- read marks and watching (D77) ----

  app.get("/api/boards/:id/replies/me", async (req) => {
    const { id } = parse(boardParam, req.params);
    await view(req, id);
    if (!req.user) return { readAt: null, watches: {} };
    const read = await db.one<{ read_at: Date }>("SELECT read_at FROM reply_reads WHERE board_id = $1 AND user_id = $2", [id, req.user.id]);
    const w = await db.query<{ widget_id: string; mode: string }>("SELECT widget_id, mode FROM widget_watches WHERE board_id = $1 AND user_id = $2", [id, req.user.id]);
    return { readAt: read?.read_at ?? null, watches: Object.fromEntries(w.map((r) => [r.widget_id, r.mode])) };
  });

  app.put("/api/boards/:id/replies/read", async (req) => {
    const { id } = parse(boardParam, req.params);
    if (!req.user) return { ok: true }; // guests keep no read marker
    await view(req, id);
    await db.query(
      `INSERT INTO reply_reads (board_id, user_id, read_at) VALUES ($1, $2, now())
       ON CONFLICT (board_id, user_id) DO UPDATE SET read_at = now()`,
      [id, req.user.id],
    );
    return { ok: true };
  });

  /** New replies by others on each of my boards (board list, D77). */
  app.get("/api/replies/unread", async (req) => {
    if (!req.user) return { unread: {} };
    const rows = await db.query<{ board_id: string; n: string }>(
      `SELECT r.board_id, count(*)::text AS n
         FROM sticky_replies r
         JOIN boards b ON b.id = r.board_id AND b.deleted_at IS NULL
         LEFT JOIN board_members m ON m.board_id = r.board_id AND m.user_id = $1
         LEFT JOIN reply_reads rr ON rr.board_id = r.board_id AND rr.user_id = $1
        WHERE (b.owner_id = $1 OR m.user_id IS NOT NULL) AND r.deleted_at IS NULL
          AND NOT (r.author_kind = 'user' AND r.author_id = $1)
          AND r.created_at > COALESCE(rr.read_at, m.created_at, b.created_at)
        GROUP BY r.board_id`,
      [req.user.id],
    );
    return { unread: Object.fromEntries(rows.map((r) => [r.board_id, Number(r.n)])) };
  });

  app.put("/api/boards/:id/widgets/:widgetId/watch", async (req) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const { mode } = parse(z.object({ mode: z.enum(["watch", "mute"]) }), req.body);
    if (!req.user) fail(401, "login_required", "ログインすると見守れます");
    await view(req, id);
    await db.query(
      `INSERT INTO widget_watches (board_id, widget_id, user_id, mode) VALUES ($1, $2, $3, $4)
       ON CONFLICT (board_id, widget_id, user_id) DO UPDATE SET mode = EXCLUDED.mode, created_at = now()`,
      [id, widgetId, req.user!.id, mode],
    );
    return { ok: true, mode };
  });

  app.delete("/api/boards/:id/widgets/:widgetId/watch", async (req) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    if (!req.user) fail(401, "login_required");
    await db.query("DELETE FROM widget_watches WHERE board_id = $1 AND widget_id = $2 AND user_id = $3", [id, widgetId, req.user!.id]);
    return { ok: true, mode: null };
  });

  return { removeByAuthor, removeReplies };
}
