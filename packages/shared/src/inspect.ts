/**
 * BoardGuard: server-side write validation for a CRDT board.
 *
 * CRDTs accept every update by design, so to reject one we keep a *shadow*
 * Y.Doc that mirrors the real document. For each incoming update:
 *
 *   1. apply it to the shadow and record which shared types changed
 *   2. map those types to widget ids / meta keys
 *   3. compare before (real doc) and after (shadow) for each changed widget
 *   4. valid   -> caller applies the same bytes to the real doc right away
 *      invalid -> the shadow is rebuilt from the real doc (rollback)
 *
 * The caller must apply accepted updates to the real doc synchronously after
 * `check` returns, so the two documents never diverge.
 */
import * as Y from "yjs";
import {
  getWidgetsMap,
  getMetaMap,
  LIMITS,
  readGuestPolicy,
  readVisibility,
  ROOT_TYPES,
  widgetToJSON,
  type WidgetData,
} from "./model.ts";
import { validateChange, type Actor, type BoardPolicy, type Change, type ValidationEnv } from "./validate.ts";

export type CheckResult = { ok: true; changes: Change[]; micros: number } | { ok: false; reason: string; micros: number };

// Internal Yjs fields used here (stable across Yjs 13.x):
//   type._item           the Item that holds a nested type (null for root types)
//   item.parent          the containing type
//   item.parentSub       the key in the containing Y.Map
//   doc.store.pendingStructs / pendingDs   updates that could not integrate yet
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyType = Y.AbstractType<any>;

export class BoardGuard {
  shadow: Y.Doc;

  constructor(private readonly real: Y.Doc) {
    this.shadow = BoardGuard.clone(real);
  }

  static clone(doc: Y.Doc): Y.Doc {
    const d = new Y.Doc({ gc: doc.gc });
    // Define root types before applying, otherwise Yjs creates generic
    // placeholders that are swapped for new instances on first getMap().
    getWidgetsMap(d);
    getMetaMap(d);
    Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
    return d;
  }

  /** Rebuild the shadow from the real document (rollback). */
  resync(): void {
    this.shadow.destroy();
    this.shadow = BoardGuard.clone(this.real);
  }

  /**
   * @param policy board permissions from the server's database. When omitted,
   *               they are read from the document's meta map (tests, M0).
   */
  check(update: Uint8Array, actor: Actor, policy?: BoardPolicy, extra: Pick<ValidationEnv, "replyKnown" | "onlyReplies"> = {}): CheckResult {
    const t0 = performance.now();
    const done = (r: { ok: true; changes: Change[] } | { ok: false; reason: string }): CheckResult => {
      if (!r.ok) this.resync();
      return { ...r, micros: Math.round((performance.now() - t0) * 1000) };
    };

    const maxBytes = actor.role === "guest" ? LIMITS.maxUpdateBytesGuest : LIMITS.maxUpdateBytesMember;
    if (update.byteLength > maxBytes) return { ok: false, reason: "update too large", micros: 0 };

    let changed: Map<AnyType, Set<string | null>> | null = null;
    const onTx = (tr: Y.Transaction) => {
      // copy: the transaction object is reused/cleared by Yjs afterwards
      changed ??= new Map();
      for (const [t, keys] of tr.changed) {
        const s = changed.get(t) ?? new Set();
        keys.forEach((k) => s.add(k));
        changed.set(t, s);
      }
    };
    this.shadow.on("afterTransaction", onTx);
    try {
      Y.applyUpdate(this.shadow, update);
    } catch {
      this.shadow.off("afterTransaction", onTx);
      return done({ ok: false, reason: "malformed update" });
    }
    this.shadow.off("afterTransaction", onTx);

    const store = (this.shadow as unknown as { store: { pendingStructs: unknown; pendingDs: unknown } }).store;
    if (store.pendingStructs || store.pendingDs) return done({ ok: false, reason: "update has missing dependencies" });

    const changes = this.collectChanges(changed ?? new Map());
    const shadowWidgets = getWidgetsMap(this.shadow);
    if (shadowWidgets.size > LIMITS.maxWidgetsPerBoard) return done({ ok: false, reason: "too many widgets" });

    const env = {
      actor,
      policy: policy ?? { visibility: readVisibility(this.real), guestPolicy: readGuestPolicy(this.real) },
      getFrame: (id: string) => readWidget(shadowWidgets, id),
      now: Date.now(),
      ...extra,
      getMeta: (key: string) => {
        const v = getMetaMap(this.shadow).get(key);
        return v instanceof Y.AbstractType ? v.toJSON() : v;
      },
    };
    for (const c of changes) {
      if (c.kind === "widget") {
        const raw = shadowWidgets.get(c.id);
        if (raw !== undefined && !(raw instanceof Y.Map)) return done({ ok: false, reason: "widget must be a Y.Map" });
        if (raw instanceof Y.Map && raw.has("text") && !(raw.get("text") instanceof Y.Text) && typeof raw.get("text") !== "string")
          return done({ ok: false, reason: "text must be Y.Text" });
        if (raw instanceof Y.Map && raw.has("rich") && !(raw.get("rich") instanceof Y.XmlFragment))
          return done({ ok: false, reason: "rich must be Y.XmlFragment" });
        if (raw instanceof Y.Map && raw.has("items")) {
          const items = raw.get("items");
          if (!(items instanceof Y.Map)) return done({ ok: false, reason: "items must be Y.Map" });
          for (const v of items.values()) if (v instanceof Y.AbstractType || !v || typeof v !== "object") return done({ ok: false, reason: "items hold plain objects" });
        }
        c.before = readWidget(getWidgetsMap(this.real), c.id);
        c.after = readWidget(shadowWidgets, c.id);
      }
      const reason = validateChange(c, env);
      if (reason) return done({ ok: false, reason: c.kind === "widget" ? `${reason} (widget ${c.id})` : reason });
    }
    return done({ ok: true, changes });
  }

  private collectChanges(changed: Map<AnyType, Set<string | null>>): Change[] {
    const widgetsRoot = getWidgetsMap(this.shadow) as unknown as AnyType;
    const metaRoot = getMetaMap(this.shadow) as unknown as AnyType;
    const widgetIds = new Set<string>();
    const metaKeys = new Set<string>();
    const unknown = new Set<string>();

    for (const [type, keys] of changed) {
      if (type === widgetsRoot) {
        keys.forEach((k) => k !== null && widgetIds.add(k));
        continue;
      }
      if (type === metaRoot) {
        keys.forEach((k) => metaKeys.add(k ?? "?"));
        continue;
      }
      // walk up to the child of a root type
      let t: AnyType = type;
      while (t._item && t._item.parent !== widgetsRoot && t._item.parent !== metaRoot) {
        t = t._item.parent as AnyType;
      }
      const item = t._item;
      if (item && item.parent === widgetsRoot && item.parentSub) widgetIds.add(item.parentSub);
      else if (item && item.parent === metaRoot) metaKeys.add(item.parentSub ?? "?");
      else unknown.add(rootName(this.shadow, t));
    }

    const out: Change[] = [];
    for (const name of unknown) if (!ROOT_TYPES.has(name)) out.push({ kind: "unknown", name });
    if (metaKeys.size) out.push({ kind: "meta", keys: [...metaKeys] });
    for (const id of widgetIds) out.push({ kind: "widget", id });
    return out;
  }
}

function readWidget(widgets: Y.Map<Y.Map<unknown>>, id: string): WidgetData | undefined {
  const m = widgets.get(id);
  return m instanceof Y.Map ? widgetToJSON(id, m) : undefined;
}

function rootName(doc: Y.Doc, t: AnyType): string {
  for (const [name, type] of doc.share) if (type === t) return name;
  return "?";
}
