/**
 * D78: comments (M4) become members-only replies. Run at start, before any
 * board is opened, for threads not moved yet:
 *   - the first comment is the root, the rest replies to it
 *   - a thread on a widget hangs on that widget; one on a place (or on a widget
 *     that is gone) becomes a note at that place
 *   - resolved threads stay resolved
 *   - everyone who wrote in a widget's thread watches that widget, so they keep
 *     getting what they got before
 *   - notifications about comments point at the reply instead (#w=&r=)
 * The comment tables stay (read-only) for one version.
 */
import * as Y from "yjs";
import { createWidgetMap, docFromState, getWidgetsMap, replyFingerprint, replyHeight, REPLY_LAYOUT, zBetween, type ReplyProps, type WidgetData } from "@hiroba/shared";
import type { Db } from "./db.ts";

interface ThreadRow {
  id: string;
  board_id: string;
  widget_id: string | null;
  x: number;
  y: number;
  resolved_at: Date | null;
  [k: string]: unknown;
}
interface CommentRow {
  id: string;
  thread_id: string;
  user_id: string | null;
  guest_id: string | null;
  author_name: string;
  body: string;
  mentions: string[] | null;
  created_at: Date;
  [k: string]: unknown;
}

export async function migrateComments(db: Db): Promise<number> {
  const boards = await db.query<{ board_id: string }>("SELECT DISTINCT board_id FROM comment_threads WHERE migrated_at IS NULL");
  let moved = 0;
  for (const { board_id: boardId } of boards) {
    const threads = await db.query<ThreadRow>("SELECT * FROM comment_threads WHERE board_id = $1 AND migrated_at IS NULL ORDER BY created_at", [boardId]);
    const comments = await db.query<CommentRow>(
      "SELECT id, thread_id, user_id, guest_id, author_name, body, mentions, created_at FROM comments WHERE board_id = $1 AND deleted_at IS NULL ORDER BY created_at",
      [boardId],
    );
    const mainRow = await db.one<{ state: Buffer }>("SELECT state FROM board_docs WHERE board_id = $1", [boardId]);
    const main = docFromState(mainRow ? new Uint8Array(mainRow.state) : Y.encodeStateAsUpdate(new Y.Doc()));
    const memRow = await db.one<{ state: Buffer }>("SELECT state FROM board_member_docs WHERE board_id = $1", [boardId]);
    const doc = docFromState(memRow ? new Uint8Array(memRow.state) : Y.encodeStateAsUpdate(new Y.Doc()));
    const widgets = getWidgetsMap(doc);
    let z: string | undefined;
    widgets.forEach((m) => {
      const v = m instanceof Y.Map ? (m.get("z") as string | undefined) : undefined;
      if (v && (!z || v > z)) z = v;
    });
    const rows: { w: WidgetData; target: string | null }[] = [];
    const watchers = new Set<string>();
    const target = new Map<string, string | null>();
    doc.transact(() => {
      for (const t of threads) {
        const list = comments.filter((c) => c.thread_id === t.id);
        if (!list.length) continue;
        const on = t.widget_id && getWidgetsMap(main).get(t.widget_id) instanceof Y.Map ? t.widget_id : null;
        const root = list[0]!.id;
        target.set(t.id, on);
        for (const c of list) {
          const isRoot = c.id === root;
          const props: ReplyProps = {
            text: c.body.slice(0, 1000),
            mentions: (c.mentions ?? []).slice(0, 20),
            images: [],
            color: "yellow",
            author: c.user_id ? { kind: "user", id: c.user_id, name: c.author_name } : c.guest_id ? { kind: "guest", id: c.guest_id, name: c.author_name } : { kind: "imported", name: c.author_name },
          };
          const at = c.created_at.getTime();
          const data: Omit<WidgetData, "id"> = {
            type: "reply",
            x: t.x,
            y: t.y,
            w: REPLY_LAYOUT.width,
            h: replyHeight({ props: props as unknown as Record<string, unknown> }),
            rotation: 0,
            locked: false,
            style: {},
            props: props as unknown as Record<string, unknown>,
            reply: {
              ...(isRoot ? (on ? { to: on } : {}) : { to: root }),
              root,
              // a note on a place stands where the comment pin was; its replies hang next to it
              attached: isRoot ? !!on : true,
              ...(isRoot && t.resolved_at ? { resolvedAt: t.resolved_at.getTime() } : {}),
            },
            v: 1,
            createdBy: c.user_id ?? c.guest_id ?? "imported",
            createdAt: at,
            updatedBy: c.user_id ?? c.guest_id ?? "imported",
            updatedAt: at,
            z: (z = zBetween(z, undefined)),
          };
          widgets.set(c.id, createWidgetMap(data));
          rows.push({ w: { ...data, id: c.id }, target: on });
          if (on && c.user_id) watchers.add(`${on}|${c.user_id}`);
        }
      }
    });
    await db.tx(async (q) => {
      await q.query(
        `INSERT INTO board_member_docs (board_id, state, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
        [boardId, Buffer.from(Y.encodeStateAsUpdate(doc))],
      );
      for (const { w, target: on } of rows) {
        const p = w.props as unknown as ReplyProps;
        await q.query(
          `INSERT INTO sticky_replies (id, board_id, widget_id, to_id, root_id, scope, author_kind, author_id, author_name, fingerprint, created_at)
           VALUES ($1, $2, $3, $4, $5, 'members', $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
          [w.id, boardId, on, w.reply!.to ?? null, w.reply!.root, p.author.kind, p.author.id ?? null, p.author.name, replyFingerprint(w), new Date(w.createdAt)],
        );
      }
      for (const key of watchers) {
        const [widgetId, userId] = key.split("|") as [string, string];
        await q.query("INSERT INTO widget_watches (board_id, widget_id, user_id, mode) VALUES ($1, $2, $3, 'watch') ON CONFLICT DO NOTHING", [boardId, widgetId, userId]);
      }
      for (const t of threads) {
        // notifications about this thread: now about its replies
        await q.query(
          `UPDATE notifications SET kind = CASE kind WHEN 'mention' THEN 'sticky_mention' ELSE 'sticky_parent' END, thread_id = $3
            WHERE board_id = $1 AND thread_id = $2 AND kind IN ('mention', 'reply')`,
          [boardId, t.id, target.get(t.id) ?? comments.find((c) => c.thread_id === t.id)?.id ?? t.id],
        );
      }
      await q.query("UPDATE comment_threads SET migrated_at = now() WHERE board_id = $1 AND migrated_at IS NULL", [boardId]);
    });
    moved += rows.length;
  }
  return moved;
}
