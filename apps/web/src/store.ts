/**
 * BoardStore: plain-object mirror of the board Y.Doc plus a spatial index.
 *
 * - Widgets are mirrored as immutable WidgetData objects; only widgets touched
 *   by a Yjs transaction get a new object, so React.memo skips the rest.
 * - An R-tree (rbush) answers "which widgets intersect this rect" for
 *   viewport culling and hit tests.
 */
import RBush from "rbush";
import * as Y from "yjs";
import {
  createWidgetMap,
  getMetaMap,
  readBackground,
  getWidgetsMap,
  widgetToJSON,
  zBetween,
  FONT_KINDS,
  type FontKind,
  type GuestPolicy,
  type TodoItem,
  type Visibility,
  type WidgetData,
} from "@hiroba/shared";
import { attachedIds, connectorBounds, connectorBox } from "@hiroba/shared";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Entry {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

type Listener = () => void;

export const LOCAL_ORIGIN = { source: "local-ui" };

export class BoardStore {
  readonly widgets = new Map<string, WidgetData>();
  /** Connectors are drawn in their own layer from live geometry, not culled by bounding box. */
  readonly connectorIds = new Set<string>();
  /** widget id → the connectors attached to it (their place follows the widget) */
  private readonly attached = new Map<string, Set<string>>();
  private readonly entries = new Map<string, Entry>();
  private readonly tree = new RBush<Entry>();
  private readonly listeners = new Set<Listener>();
  private maxZ: string | undefined;
  private minZ: string | undefined;
  version = 0;
  readonly undo: Y.UndoManager;

  constructor(
    readonly doc: Y.Doc,
    readonly userId: string,
  ) {
    const ymap = getWidgetsMap(doc);
    this.undo = new Y.UndoManager([ymap], { trackedOrigins: new Set([LOCAL_ORIGIN]), captureTimeout: 400 });
    this.loadAll();
    ymap.observeDeep((events) => {
      const ids = new Set<string>();
      for (const ev of events) {
        if (ev.target === ymap) {
          ev.changes.keys.forEach((_c, k) => ids.add(k));
        } else {
          // nested change: find the widget map that contains it
          let t: Y.AbstractType<unknown> = ev.target;
          while (t._item && t._item.parent !== (ymap as unknown)) t = t._item.parent as Y.AbstractType<unknown>;
          if (t._item?.parentSub) ids.add(t._item.parentSub);
        }
      }
      this.refresh(ids);
    });
    getMetaMap(doc).observe(() => this.emit());
  }

  private loadAll() {
    const ymap = getWidgetsMap(this.doc);
    const items: Entry[] = [];
    ymap.forEach((m, id) => {
      if (!(m instanceof Y.Map)) return;
      const w = widgetToJSON(id, m);
      this.widgets.set(id, w);
      if (w.type === "connector") this.attach(w);
      if (!this.maxZ || w.z > this.maxZ) this.maxZ = w.z;
      if (!this.minZ || w.z < this.minZ) this.minZ = w.z;
    });
    for (const w of this.widgets.values()) {
      const e = this.toEntry(w);
      this.entries.set(w.id, e);
      items.push(e);
    }
    this.tree.load(items); // bulk load is much faster than inserts
    this.emit();
  }

  private refresh(ids: Set<string>) {
    const ymap = getWidgetsMap(this.doc);
    const reindex = new Set<string>();
    for (const id of ids) {
      const prev = this.widgets.get(id);
      if (prev?.type === "connector") this.detach(prev);
      const m = ymap.get(id);
      if (m instanceof Y.Map) {
        const w = widgetToJSON(id, m);
        this.widgets.set(id, w);
        if (w.type === "connector") this.attach(w);
        if (!this.maxZ || w.z > this.maxZ) this.maxZ = w.z;
        if (!this.minZ || w.z < this.minZ) this.minZ = w.z;
      } else {
        this.widgets.delete(id);
      }
      reindex.add(id);
      // connectors attached to a widget that moved, resized or went away move with it
      this.attached.get(id)?.forEach((c) => reindex.add(c));
    }
    for (const id of reindex) {
      const old = this.entries.get(id);
      if (old) {
        this.tree.remove(old);
        this.entries.delete(id);
      }
      const w = this.widgets.get(id);
      if (!w) continue;
      const e = this.toEntry(w);
      this.entries.set(id, e);
      this.tree.insert(e);
    }
    this.emit();
  }

  private attach(c: WidgetData) {
    this.connectorIds.add(c.id);
    for (const id of attachedIds(c)) (this.attached.get(id) ?? this.attached.set(id, new Set()).get(id)!).add(c.id);
  }

  private detach(c: WidgetData) {
    this.connectorIds.delete(c.id);
    for (const id of attachedIds(c)) {
      const set = this.attached.get(id);
      set?.delete(c.id);
      if (set?.size === 0) this.attached.delete(id);
    }
  }

  /** Index entry: a connector's box comes from where it is drawn, not from its stored hint. */
  private toEntry(w: WidgetData): Entry {
    if (w.type !== "connector") return toEntry(w);
    return { ...connectorBounds(w, this.widgets), id: w.id };
  }

  /** The connectors attached to these widgets. */
  connectorsOf(ids: Iterable<string>): Set<string> {
    const out = new Set<string>();
    for (const id of ids) this.attached.get(id)?.forEach((c) => out.add(c));
    return out;
  }

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  /** Widgets intersecting a world rect, sorted by z (back to front). */
  query(r: Rect): WidgetData[] {
    const hits = this.tree.search({ minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h });
    const out: WidgetData[] = [];
    for (const e of hits) {
      const w = this.widgets.get(e.id);
      if (w) out.push(w);
    }
    out.sort(byZ);
    return out;
  }

  bounds(): Rect | null {
    if (this.widgets.size === 0) return null;
    const b = this.tree.toJSON() as { minX: number; minY: number; maxX: number; maxY: number };
    return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
  }

  get meta() {
    const m = getMetaMap(this.doc);
    return {
      title: (m.get("title") as string) ?? "",
      visibility: (m.get("visibility") as Visibility) ?? "private",
      guestPolicy: m.get("guestPolicy") as GuestPolicy | undefined,
      initialView: m.get("initialView") as { x: number; y: number; zoom: number } | undefined,
      /** the board's default font (M8): one of the font kinds, else the app's */
      defaultFont: (FONT_KINDS as readonly string[]).includes(m.get("defaultFont") as string) ? (m.get("defaultFont") as FontKind) : undefined,
      /** reactions on widgets (M9, D66); on unless the owner turned them off */
      reactions: m.get("reactions") !== false,
      /** the board's background and grid (M10, D71) */
      background: readBackground(m.get("background")),
    };
  }

  setMeta(key: string, value: unknown) {
    getMetaMap(this.doc).set(key, value);
  }

  // ---- mutations (all tagged with LOCAL_ORIGIN so undo tracks them) ----

  create(partial: Partial<WidgetData> & Pick<WidgetData, "type" | "x" | "y" | "w" | "h">): string {
    const id = newId();
    const now = Date.now();
    // frames go to the back so they never cover existing widgets
    const z = partial.type === "frame" ? zBetween(undefined, this.minZ) : zBetween(this.maxZ, undefined);
    const data: Omit<WidgetData, "id"> = {
      rotation: 0,
      locked: false,
      style: {},
      props: {},
      v: 1,
      createdBy: this.userId,
      createdAt: now,
      updatedBy: this.userId,
      updatedAt: now,
      ...partial,
      z,
    };
    this.doc.transact(() => getWidgetsMap(this.doc).set(id, createWidgetMap(data)), LOCAL_ORIGIN);
    return id;
  }

  update(id: string, patch: Partial<Omit<WidgetData, "id" | "text">>) {
    this.updateMany([[id, patch]]);
  }

  updateMany(patches: [string, Partial<Omit<WidgetData, "id" | "text">>][]) {
    const ymap = getWidgetsMap(this.doc);
    this.doc.transact(() => {
      for (const [id, patch] of patches) {
        const m = ymap.get(id);
        if (!m) continue;
        for (const [k, v] of Object.entries(patch)) m.set(k, withoutUndefined(v));
        m.set("updatedBy", this.userId);
        m.set("updatedAt", Date.now());
      }
      // keep the stored box of connectors that follow these widgets true (the server,
      // exports and older clients read it); the mirror is refreshed after this transaction
      const moved = patches.filter(([, p]) => "x" in p || "y" in p || "w" in p || "h" in p || "props" in p).map(([id]) => id);
      if (!moved.length) return;
      const live = new Map(this.widgets);
      for (const [id] of patches) {
        const m = ymap.get(id);
        if (m) live.set(id, widgetToJSON(id, m));
      }
      for (const cid of new Set([...this.connectorsOf(moved), ...moved.filter((id) => live.get(id)?.type === "connector")])) {
        const c = live.get(cid);
        const m = ymap.get(cid);
        if (!c || !m) continue;
        const bb = connectorBounds(c, live);
        const box = connectorBox({ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.maxY });
        if (box.x !== c.x || box.y !== c.y || box.w !== c.w || box.h !== c.h) for (const [k, v] of Object.entries(box)) m.set(k, v);
      }
    }, LOCAL_ORIGIN);
  }

  /** Apply a text edit as a minimal splice so concurrent edits merge. */
  setText(id: string, next: string) {
    const m = getWidgetsMap(this.doc).get(id);
    const t = m?.get("text");
    if (!(t instanceof Y.Text)) return;
    const prev = t.toString();
    if (prev === next) return;
    let s = 0;
    while (s < prev.length && s < next.length && prev[s] === next[s]) s++;
    let e = 0;
    while (e < prev.length - s && e < next.length - s && prev[prev.length - 1 - e] === next[next.length - 1 - e]) e++;
    this.doc.transact(() => {
      if (prev.length - s - e > 0) t.delete(s, prev.length - s - e);
      if (next.length - s - e > 0) t.insert(s, next.slice(s, next.length - e));
      m!.set("updatedBy", this.userId);
      m!.set("updatedAt", Date.now());
    }, LOCAL_ORIGIN);
  }

  /** Add, change (item) or remove (null) one checklist item (D63): items merge one by one. */
  setTodoItem(id: string, itemId: string, item: TodoItem | null) {
    const m = getWidgetsMap(this.doc).get(id);
    if (!m) return;
    this.doc.transact(() => {
      let items = m.get("items");
      if (!(items instanceof Y.Map)) {
        items = new Y.Map<unknown>();
        m.set("items", items);
      }
      const map = items as Y.Map<unknown>;
      if (item) map.set(itemId, Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)));
      else map.delete(itemId);
      m.set("updatedBy", this.userId);
      m.set("updatedAt", Date.now());
    }, LOCAL_ORIGIN);
  }

  /** The live rich-text fragment of a text widget, if it has one. */
  getRich(id: string): Y.XmlFragment | undefined {
    const f = getWidgetsMap(this.doc).get(id)?.get("rich");
    return f instanceof Y.XmlFragment ? f : undefined;
  }

  /** Mark a widget as edited by us (rich-text edits do not touch its keys). */
  touch(id: string) {
    const m = getWidgetsMap(this.doc).get(id);
    if (!m || m.get("updatedBy") === this.userId) return;
    this.doc.transact(() => {
      m.set("updatedBy", this.userId);
      m.set("updatedAt", Date.now());
    }, LOCAL_ORIGIN);
  }

  /** Delete widgets, and the connectors attached to them. */
  remove(ids: string[]) {
    const ymap = getWidgetsMap(this.doc);
    const gone = new Set(ids);
    for (const cid of this.connectorIds) {
      const c = this.widgets.get(cid);
      const from = c?.props.from as { id?: string } | undefined;
      const to = c?.props.to as { id?: string } | undefined;
      if ((from?.id && gone.has(from.id)) || (to?.id && gone.has(to.id))) gone.add(cid);
    }
    this.doc.transact(() => gone.forEach((id) => ymap.delete(id)), LOCAL_ORIGIN);
  }

  bringToFront(ids: string[]) {
    const sorted = (ids.map((id) => this.widgets.get(id)).filter(Boolean) as WidgetData[]).sort(byZ);
    let z = this.maxZ;
    this.updateMany(sorted.map((w) => [w.id, { z: (z = zBetween(z, undefined)) }]));
  }

  sendToBack(ids: string[]) {
    let minZ: string | undefined;
    this.widgets.forEach((w) => (minZ = !minZ || w.z < minZ ? w.z : minZ));
    this.minZ = minZ;
    const sorted = (ids.map((id) => this.widgets.get(id)).filter(Boolean) as WidgetData[]).sort(byZ).reverse();
    let z = minZ;
    this.updateMany(sorted.map((w) => [w.id, { z: (z = zBetween(undefined, z)) }]));
  }
}

/** Drop undefined entries of a props / style object (an option set back to its default is left out). */
function withoutUndefined(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
}

const byZ = (a: WidgetData, b: WidgetData) => (a.z < b.z ? -1 : a.z > b.z ? 1 : 0);

function toEntry(w: WidgetData): Entry {
  return { minX: w.x, minY: w.y, maxX: w.x + w.w, maxY: w.y + w.h, id: w.id };
}

export function newId(): string {
  const t = Date.now().toString(36);
  const r = crypto.getRandomValues(new Uint32Array(2));
  return t + r[0]!.toString(36) + r[1]!.toString(36);
}
