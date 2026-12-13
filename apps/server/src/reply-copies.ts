/**
 * Replies in a copied or imported board (M11, D74): they come along, but the
 * new board's server did not write them, so they are adopted: the author keeps
 * only the name, as "(読み込み)" (an imported author), and a sticky_replies row
 * is made so they behave like any reply there (undo, delete, limits).
 */
import * as Y from "yjs";
import { getWidgetsMap, replyFingerprint, replyProps, threadTarget, widgetToJSON, type ReplyProps, type ReplyScope, type WidgetData } from "@hiroba/shared";
import type { Queryable } from "./db.ts";

/** Asset hashes a doc's replies show (their images and link thumbnails). */
export function replyImages(doc: Y.Doc): Set<string> {
  const out = new Set<string>();
  getWidgetsMap(doc).forEach((m, id) => {
    if (!(m instanceof Y.Map) || m.get("type") !== "reply") return;
    const p = replyProps(widgetToJSON(id, m));
    for (const h of p.images ?? []) out.add(h);
    if (p.link?.imageAssetId) out.add(p.link.imageAssetId);
  });
  return out;
}

/** Remove every reply from a doc (templates without replies). */
export function dropReplies(doc: Y.Doc) {
  const w = getWidgetsMap(doc);
  const ids: string[] = [];
  w.forEach((m, id) => m instanceof Y.Map && m.get("type") === "reply" && ids.push(id));
  doc.transact(() => ids.forEach((id) => w.delete(id)));
}

/**
 * Rewrite the replies of a doc as imported (author: name only), with images
 * renamed by `remap`. Returns them (as now written) for adoptRows.
 */
export function adoptReplies(doc: Y.Doc, remap: (hash: string) => string | undefined = (h) => h): WidgetData[] {
  const out: WidgetData[] = [];
  const w = getWidgetsMap(doc);
  doc.transact(() => {
    w.forEach((m, id) => {
      if (!(m instanceof Y.Map) || m.get("type") !== "reply") return;
      const p = replyProps(widgetToJSON(id, m));
      const name = p.author.kind === "imported" ? p.author.name : `${p.author.name} (読み込み)`.slice(0, 100);
      const next: ReplyProps = {
        ...p,
        mentions: [],
        images: (p.images ?? []).map((h) => remap(h)).filter((h): h is string => !!h),
        author: { kind: "imported", name },
      };
      if (p.link?.imageAssetId) {
        const h = remap(p.link.imageAssetId);
        next.link = { ...p.link };
        if (h) next.link.imageAssetId = h;
        else delete next.link.imageAssetId;
      }
      m.set("props", next);
      m.set("createdBy", "imported");
      m.set("updatedBy", "imported");
      out.push(widgetToJSON(id, m));
    });
  });
  return out;
}

/** The sticky_replies rows of adopted replies. */
export async function adoptRows(q: Queryable, boardId: string, replies: WidgetData[], scope: ReplyScope, all: Map<string, WidgetData>) {
  for (const r of replies) {
    await q.query(
      `INSERT INTO sticky_replies (id, board_id, widget_id, to_id, root_id, scope, author_kind, author_id, author_name, fingerprint, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'imported', NULL, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [r.id, boardId, threadTarget(all, r) ?? null, r.reply?.to ?? null, r.reply?.root ?? r.id, scope, replyProps(r).author.name, replyFingerprint(r), new Date(r.createdAt)],
    );
  }
}

/** All widgets of docs, by id. */
export function widgetsOf(...docs: Y.Doc[]): Map<string, WidgetData> {
  const all = new Map<string, WidgetData>();
  for (const d of docs) getWidgetsMap(d).forEach((m, id) => m instanceof Y.Map && all.set(id, widgetToJSON(id, m)));
  return all;
}
