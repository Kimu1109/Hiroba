/**
 * Copy one widget's look and paste it onto others (M8). Only the look moves:
 * style values the target type uses, the shape kind, a connector's line look,
 * an ink stroke's colour and width. Kept in the browser, so it also pastes
 * onto another board.
 */
import { STYLE_GROUPS, type WidgetData } from "@hiroba/shared";
import type { BoardStore } from "./store.ts";

const KEY = "hiroba-format";
/** props that are part of a type's look */
const LOOK_PROPS: Record<string, readonly string[]> = {
  shape: ["shape", "tail"],
  connector: ["arrow", "color", "width", "route", "dash", "startCap", "endCap"],
  ink: ["color", "width"],
};

export interface CopiedFormat {
  type: string;
  style: Record<string, unknown>;
  props: Record<string, unknown>;
}

export function copyFormat(w: WidgetData): CopiedFormat {
  const props: Record<string, unknown> = {};
  for (const k of LOOK_PROPS[w.type] ?? []) if (w.props[k] !== undefined) props[k] = w.props[k];
  const f = { type: w.type, style: { ...w.style }, props };
  try {
    localStorage.setItem(KEY, JSON.stringify(f));
  } catch {
    /* private mode: only this page keeps it */
  }
  memory = f;
  return f;
}

let memory: CopiedFormat | null = null;
export function copiedFormat(): CopiedFormat | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as CopiedFormat;
  } catch {
    /* fall back to memory */
  }
  return memory;
}

/** The patch that gives `target` the copied look (null: nothing applies to that type). */
export function formatPatch(f: CopiedFormat, target: WidgetData): Partial<WidgetData> | null {
  const patch: Partial<WidgetData> = {};
  const keys = STYLE_GROUPS[target.type] ?? [];
  if (keys.length) {
    const style: Record<string, string | number> = { ...target.style };
    // the copied look wins for every key the target uses; keys it did not set go back to the default
    for (const k of keys) {
      const v = f.style[k];
      if (v === undefined) delete style[k];
      else if (typeof v === "string" || typeof v === "number") style[k] = v;
    }
    patch.style = style;
  }
  const lp = LOOK_PROPS[target.type] ?? [];
  if (lp.length && f.type === target.type) {
    const props = { ...target.props };
    for (const k of lp) if (f.props[k] !== undefined) props[k] = f.props[k];
    patch.props = props;
  }
  return patch.style || patch.props ? patch : null;
}

/** Paste the copied look onto these widgets (locked ones are skipped). Returns how many changed. */
export function pasteFormat(store: BoardStore, ids: Iterable<string>): number {
  const f = copiedFormat();
  if (!f) return 0;
  const patches: [string, Partial<WidgetData>][] = [];
  for (const id of ids) {
    const w = store.widgets.get(id);
    if (!w || w.locked) continue;
    const p = formatPatch(f, w);
    if (p) patches.push([id, p]);
  }
  if (patches.length) store.updateMany(patches);
  return patches.length;
}
