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
import { attachedIds, connectorBounds, connectorBox, layoutReplies, type ReplyFold, type ReplyLayout } from "@hiroba/shared";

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
/** edits of the members' document (M11, D78): not undoable */
export const MEMBERS_ORIGIN = { source: "local-ui-members" };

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
    this.observe(doc);
    getMetaMap(doc).observe(() => this.emit());
  }

  /** Watch a document's widgets: changed ids are refreshed from it. */
  private observe(doc: Y.Doc) {
    const ymap = getWidgetsMap(doc);
    const handler = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
      const ids = new Set<string>();
      for (const ev of events) {
        if (ev.target === (ymap as unknown)) {
          ev.changes.keys.forEach((_c, k) => ids.add(k));
        } else {
          // nested change: find the widget map that contains it
          let t: Y.AbstractType<unknown> = ev.target;
          while (t._item && t._item.parent !== (ymap as unknown)) t = t._item.parent as Y.AbstractType<unknown>;
          if (t._item?.parentSub) ids.add(t._item.parentSub);
        }
      }
      this.refresh(ids, doc);
    };
    ymap.observeDeep(handler);
    return () => ymap.unobserveDeep(handler);
  }

  // ---- the members' document (M11, D78): members-only replies, shown with the board's widgets ----
  private members: Y.Doc | null = null;
  private unobserveMembers: (() => void) | null = null;
  /** ids of widgets that live in the members' document */
  readonly membersIds = new Set<string>();

  /** Show (and edit, for editors) the replies of a board's members' document; null to stop. */
  attachMembers(doc: Y.Doc | null) {
    this.unobserveMembers?.();
    const old = [...this.membersIds];
    this.membersIds.clear();
    this.members = doc;
    const ids = new Set(old);
    if (doc) {
      getWidgetsMap(doc).forEach((_m, id) => ids.add(id));
      this.unobserveMembers = this.observe(doc);
    }
    for (const id of old) if (!doc || !getWidgetsMap(doc).has(id)) this.raw.delete(id);
    this.refresh(ids, doc ?? this.doc, true);
  }

  /** The document a widget lives in. */
  docOf(id: string): Y.Doc {
    return this.members && this.membersIds.has(id) ? this.members : this.doc;
  }
  private originOf(doc: Y.Doc) {
    return doc === this.doc ? LOCAL_ORIGIN : MEMBERS_ORIGIN;
  }
  private ymapOf(id: string) {
    return getWidgetsMap(this.docOf(id));
  }

  private loadAll() {
    const ymap = getWidgetsMap(this.doc);
    const items: Entry[] = [];
    ymap.forEach((m, id) => {
      if (!(m instanceof Y.Map)) return;
      const w = widgetToJSON(id, m);
      this.raw.set(id, w);
      if (w.type === "reply") this.replyIds.add(id);
      this.widgets.set(id, w);
      if (w.type === "connector") this.attach(w);
      if (!this.maxZ || w.z > this.maxZ) this.maxZ = w.z;
      if (!this.minZ || w.z < this.minZ) this.minZ = w.z;
    });
    if (this.replyIds.size) this.relayout(new Set());
    for (const w of this.widgets.values()) {
      const e = this.toEntry(w);
      this.entries.set(w.id, e);
      items.push(e);
    }
    this.tree.load(items); // bulk load is much faster than inserts
    this.emit();
  }

  private refresh(ids: Set<string>, doc: Y.Doc, attaching = false) {
    const ymap = getWidgetsMap(doc);
    const reindex = new Set<string>();
    let replies = false;
    for (const id of ids) {
      const prev = this.raw.get(id);
      if (prev?.type === "connector") this.detach(prev);
      if (prev?.type === "reply") replies = true;
      const m = ymap.get(id);
      if (m instanceof Y.Map) {
        const w = widgetToJSON(id, m);
        this.raw.set(id, w);
        if (doc !== this.doc) this.membersIds.add(id);
        if (w.type === "reply") {
          this.replyIds.add(id);
          replies = true;
        }
        this.widgets.set(id, w);
        if (w.type === "connector") this.attach(w);
        if (!this.maxZ || w.z > this.maxZ) this.maxZ = w.z;
        if (!this.minZ || w.z < this.minZ) this.minZ = w.z;
      } else if (doc === this.docOf(id) || attaching) {
        // (gone from this document; a widget of the other document with the same id stays)
        this.raw.delete(id);
        this.widgets.delete(id);
        this.replyIds.delete(id);
        if (doc !== this.doc) this.membersIds.delete(id);
      }
      reindex.add(id);
      // connectors attached to a widget that moved, resized or went away move with it
      this.attached.get(id)?.forEach((c) => reindex.add(c));
      if (this.anchors.has(id)) replies = true;
    }
    // replies in a column move with what they answer (M11, D74)
    if (replies) for (const id of this.relayout(ids)) reindex.add(id);
    this.reindex(reindex);
    this.emit();
  }

  private reindex(ids: Iterable<string>) {
    for (const id of ids) {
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
  }

  // ---- the reply columns (M11, D74) ----
  /** widgets as stored (attached replies at their stored, unused place) */
  readonly raw = new Map<string, WidgetData>();
  readonly replyIds = new Set<string>();
  /** widgets that have a column of replies (moving them moves the column) */
  private anchors = new Set<string>();
  layout: ReplyLayout = { place: new Map(), hidden: new Set(), columns: new Map() };
  /** per-person folding of each column (kept on the device) */
  private folds: Record<string, ReplyFold> = {};
  private foldAllMode: ReplyFold | null = null;
  setFolds(folds: Record<string, ReplyFold>) {
    this.folds = folds;
    this.reflowReplies();
  }
  get foldState() {
    return this.folds;
  }
  foldOf(anchor: string): ReplyFold {
    return this.folds[anchor] ?? this.foldAllMode ?? "auto";
  }
  setFold(anchor: string, f: ReplyFold) {
    this.folds = { ...this.folds, [anchor]: f };
    this.reflowReplies();
  }
  /** "fold all / unfold all" from the zoom bar */
  foldAll(f: ReplyFold | null) {
    this.foldAllMode = f;
    this.folds = {};
    this.reflowReplies();
  }
  get foldAllState() {
    return this.foldAllMode;
  }
  /** keep the board's replies off this screen (the owner's "hide in public" for people who are not members, D75) */
  private hideReplies = false;
  setHideReplies(hide: boolean) {
    if (hide === this.hideReplies) return;
    this.hideReplies = hide;
    this.reflowReplies();
  }
  reflowReplies() {
    this.reindex(this.relayout(new Set()));
    this.emit();
  }

  /** Recompute the columns; returns ids whose shown box changed. */
  private relayout(_changed: Set<string>): Set<string> {
    const lay = layoutReplies((id) => this.raw.get(id), [...this.replyIds].map((id) => this.raw.get(id)!).filter(Boolean), (a) => this.foldOf(a));
    const out = new Set<string>();
    for (const id of this.replyIds) {
      const r = this.raw.get(id);
      if (!r) continue;
      const cur = this.widgets.get(id);
      if (lay.hidden.has(id) || (this.hideReplies && !this.membersIds.has(id))) {
        if (cur) (this.widgets.delete(id), out.add(id));
        continue;
      }
      const p = lay.place.get(id);
      const next = p ? (cur && cur !== r && cur.x === p.x && cur.y === p.y && cur.h === p.h && sameRaw(cur, r) ? cur : { ...r, x: p.x, y: p.y, w: p.w, h: p.h }) : r;
      if (next !== cur) (this.widgets.set(id, next), out.add(id));
    }
    this.layout = lay;
    this.anchors = new Set([...lay.columns.keys(), ...[...this.replyIds].map((id) => this.raw.get(id)?.reply?.to).filter((x): x is string => !!x)]);
    return out;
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
    // replies of the members' document (D78) change there (not part of undo)
    const mine = patches.filter(([id]) => !this.membersIds.has(id));
    const theirs = patches.filter(([id]) => this.membersIds.has(id));
    if (theirs.length && this.members) this.members.transact(() => this.patchIn(getWidgetsMap(this.members!), theirs), MEMBERS_ORIGIN);
    if (!mine.length) return;
    patches = mine;
    const ymap = getWidgetsMap(this.doc);
    this.doc.transact(() => {
      this.patchIn(ymap, patches);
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

  /** Write patches into one document's widgets. A reply moved by hand leaves its column (D74). */
  private patchIn(ymap: Y.Map<Y.Map<unknown>>, patches: [string, Partial<Omit<WidgetData, "id" | "text">>][]) {
    const moving = new Set(patches.filter(([, p]) => "x" in p || "y" in p).map(([id]) => id));
    for (const [id, patch] of patches) {
      const m = ymap.get(id);
      if (!m) continue;
      const raw = this.raw.get(id);
      if (raw?.type === "reply" && raw.reply?.attached && ("x" in patch || "y" in patch)) {
        // moved together with what it hangs on: it stays in the column
        if (threadAnchorOf(raw, this.raw) && moving.has(threadAnchorOf(raw, this.raw)!)) continue;
        m.set("reply", { ...raw.reply, attached: false });
      }
      for (const [k, v] of Object.entries(patch)) m.set(k, withoutUndefined(v));
      m.set("updatedBy", this.userId);
      m.set("updatedAt", Date.now());
    }
  }

  /** Apply a text edit as a minimal splice so concurrent edits merge. */
  setText(id: string, next: string) {
    const doc = this.docOf(id);
    const m = getWidgetsMap(doc).get(id);
    const t = m?.get("text");
    if (!(t instanceof Y.Text)) return;
    const prev = t.toString();
    if (prev === next) return;
    let s = 0;
    while (s < prev.length && s < next.length && prev[s] === next[s]) s++;
    let e = 0;
    while (e < prev.length - s && e < next.length - s && prev[prev.length - 1 - e] === next[next.length - 1 - e]) e++;
    doc.transact(() => {
      if (prev.length - s - e > 0) t.delete(s, prev.length - s - e);
      if (next.length - s - e > 0) t.insert(s, next.slice(s, next.length - e));
      m!.set("updatedBy", this.userId);
      m!.set("updatedAt", Date.now());
    }, this.originOf(doc));
  }

  /** Add, change (item) or remove (null) one checklist item (D63): items merge one by one. */
  setTodoItem(id: string, itemId: string, item: TodoItem | null) {
    const m = this.ymapOf(id).get(id);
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
    const f = this.ymapOf(id).get(id)?.get("rich");
    return f instanceof Y.XmlFragment ? f : undefined;
  }

  /** Mark a widget as edited by us (rich-text edits do not touch its keys). */
  touch(id: string) {
    const doc = this.docOf(id);
    const m = getWidgetsMap(doc).get(id);
    if (!m || m.get("updatedBy") === this.userId) return;
    doc.transact(() => {
      m.set("updatedBy", this.userId);
      m.set("updatedAt", Date.now());
    }, this.originOf(doc));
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
    const theirs = [...gone].filter((id) => this.membersIds.has(id));
    if (theirs.length && this.members) this.members.transact(() => theirs.forEach((id) => getWidgetsMap(this.members!).delete(id)), MEMBERS_ORIGIN);
    this.doc.transact(() => gone.forEach((id) => !this.membersIds.has(id) && ymap.delete(id)), LOCAL_ORIGIN);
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

/** Same stored widget apart from its place (a reply shown in its column keeps its object). */
function sameRaw(shown: WidgetData, raw: WidgetData): boolean {
  return shown.v === raw.v && shown.updatedAt === raw.updatedAt && shown.z === raw.z && shown.props === raw.props && shown.reply === raw.reply && shown.style === raw.style && shown.locked === raw.locked;
}

/** The widget at the top of an attached reply's column (what the column hangs on). */
function threadAnchorOf(r: WidgetData, all: Map<string, WidgetData>): string | undefined {
  let cur: WidgetData | undefined = r;
  for (let i = 0; i < 50 && cur?.type === "reply" && cur.reply?.attached && cur.reply.to; i++) cur = all.get(cur.reply.to);
  return cur && cur !== r ? cur.id : undefined;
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
