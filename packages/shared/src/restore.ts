/**
 * Restoring a snapshot as a *forward* change.
 *
 * A CRDT cannot rewind: clients keep their history and would merge the old
 * state straight back. Instead, the current document is edited to match the
 * snapshot (widgets added / replaced / removed, meta keys copied) in one
 * transaction, which syncs to everyone like any other edit.
 */
import * as Y from "yjs";
import { getMetaMap, getWidgetsMap } from "./model.ts";

/** Deep copy of a widget map that belongs to another document. */
export function cloneWidgetMap(src: Y.Map<unknown>): Y.Map<unknown> {
  const out = new Y.Map<unknown>();
  src.forEach((v, k) => out.set(k, cloneValue(v)));
  return out;
}

function cloneValue(v: unknown): unknown {
  if (v instanceof Y.Text) {
    const t = new Y.Text();
    t.applyDelta(v.toDelta());
    return t;
  }
  if (v instanceof Y.XmlFragment && !(v instanceof Y.XmlElement)) {
    const f = new Y.XmlFragment();
    f.insert(0, v.toArray().map((c) => (c as Y.XmlElement | Y.XmlText).clone()));
    return f;
  }
  if (v instanceof Y.Map) return cloneWidgetMap(v);
  if (v instanceof Y.AbstractType) throw new Error("unsupported shared type in widget");
  return v === undefined ? v : structuredClone(v);
}

const fingerprint = (m: unknown) => (m instanceof Y.Map ? JSON.stringify(m.toJSON()) : "");

/**
 * Make `target` look like `source`. Unchanged widgets are left alone (no
 * churn for collaborators). Returns what changed.
 */
export function restoreInto(target: Y.Doc, source: Y.Doc, origin?: unknown) {
  const tw = getWidgetsMap(target);
  const sw = getWidgetsMap(source);
  const stats = { removed: 0, replaced: 0, added: 0 };
  target.transact(() => {
    for (const id of [...tw.keys()]) {
      if (!sw.has(id)) {
        tw.delete(id);
        stats.removed++;
      }
    }
    sw.forEach((m, id) => {
      const cur = tw.get(id);
      if (!cur) stats.added++;
      else if (fingerprint(cur) === fingerprint(m)) return;
      else stats.replaced++;
      tw.set(id, cloneWidgetMap(m));
    });
    const tm = getMetaMap(target);
    const sm = getMetaMap(source);
    for (const k of [...tm.keys()]) if (!sm.has(k)) tm.delete(k);
    sm.forEach((v, k) => {
      if (JSON.stringify(tm.get(k)) !== JSON.stringify(v)) tm.set(k, cloneValue(v));
    });
  }, origin);
  return stats;
}

/** A standalone doc from a stored state (with root types defined first). */
export function docFromState(state: Uint8Array): Y.Doc {
  const d = new Y.Doc();
  getWidgetsMap(d);
  getMetaMap(d);
  Y.applyUpdate(d, state);
  return d;
}
