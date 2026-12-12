/**
 * Board document model shared by client and server.
 *
 * One board = one Y.Doc:
 *   meta:    Y.Map   board-level settings (title, initialView, guestPolicy, ...)
 *   widgets: Y.Map<widgetId, Y.Map>  one nested Y.Map per widget
 *
 * A widget's Y.Map holds plain JSON values for every key except `text`,
 * which is a Y.Text so concurrent typing merges character by character.
 */
import * as Y from "yjs";
import { generateKeyBetween } from "fractional-indexing";

export const WIDGET_TYPES = ["sticky", "text", "shape", "image", "button", "frame", "ink", "connector", "chat", "calendar", "embed", "plugin"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export type Role = "owner" | "editor" | "viewer" | "guest";

export type Visibility = "private" | "team" | "link" | "public-view" | "public-edit";

export interface GuestPolicy {
  canEdit: boolean;
  canChat: boolean;
  canUploadImage: boolean;
  canSetDisplayName: boolean;
  /** Empty = whole board (only meaningful when canEdit). */
  editableFrameIds: string[];
  canEditOthers: boolean;
}

export const DEFAULT_GUEST_POLICY: GuestPolicy = {
  canEdit: false,
  canChat: true,
  canUploadImage: false,
  canSetDisplayName: true,
  editableFrameIds: [],
  canEditOthers: false,
};

export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** A connector end: attached to a widget (follows it), or a free point. x/y is the last known position. */
export interface ConnectorEnd {
  id?: string;
  x: number;
  y: number;
}

export type JumpTarget =
  | { kind: "jumpToPoint"; x: number; y: number; zoom?: number }
  | { kind: "jumpToWidget"; widgetId: string }
  | { kind: "openUrl"; url: string }
  /** another board of this server (M7, D53), optionally at one of its widgets (usually a frame) */
  | { kind: "openBoard"; boardId: string; widgetId?: string };

/** Plain-JSON snapshot of a widget (Y.Text flattened to string). */
export interface WidgetData {
  id: string;
  type: WidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: string;
  locked: boolean;
  parentId?: string;
  style: Record<string, string | number>;
  props: Record<string, unknown>;
  /** plain text (sticky, shape, legacy text widgets) */
  text?: string;
  /** rich text (text widgets): read-only XML view of the Y.XmlFragment */
  rich?: string;
  v: number;
  createdBy: string;
  createdAt: number;
  updatedBy: string;
  updatedAt: number;
}

export const LIMITS = {
  maxCoord: 1e7,
  maxSize: 1e5,
  maxTextLength: 10_000,
  /** XML of a rich text widget, markup included */
  maxRichLength: 100_000,
  maxInkPoints: 20_000,
  maxWidgetsPerBoard: 20_000,
  /** JSON a plugin widget may keep in its props.data */
  maxPluginDataBytes: 32 * 1024,
  /** Members may send large updates (imports, offline catch-up). */
  maxUpdateBytesMember: 16 * 1024 * 1024,
  /** Anonymous guests are limited hard: a guest edit is a few KB at most. */
  maxUpdateBytesGuest: 64 * 1024,
} as const;

export const getWidgetsMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("widgets");
export const getMetaMap = (doc: Y.Doc) => doc.getMap<unknown>("meta");

/** Root-level shared types a board document may contain. */
export const ROOT_TYPES = new Set(["widgets", "meta"]);

export function widgetToJSON(id: string, m: Y.Map<unknown>): WidgetData {
  const o = m.toJSON() as Record<string, unknown>;
  return { ...(o as unknown as WidgetData), id };
}

export function readGuestPolicy(doc: Y.Doc): GuestPolicy {
  const p = getMetaMap(doc).get("guestPolicy") as Partial<GuestPolicy> | undefined;
  return { ...DEFAULT_GUEST_POLICY, ...(p ?? {}) };
}

export function readVisibility(doc: Y.Doc): Visibility {
  return (getMetaMap(doc).get("visibility") as Visibility | undefined) ?? "private";
}

/** Create a widget Y.Map from plain data. `text` becomes a Y.Text. */
export function createWidgetMap(data: Omit<WidgetData, "id">): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(data)) {
    if (k === "text") {
      const t = new Y.Text();
      t.insert(0, String(v ?? ""));
      m.set("text", t);
    } else if (k === "rich") {
      // starts empty; the editor fills it (paragraph text given here becomes the first paragraph)
      const f = new Y.XmlFragment();
      const para = new Y.XmlElement("paragraph");
      if (v) para.insert(0, [new Y.XmlText(String(v))]);
      f.insert(0, [para]);
      m.set("rich", f);
    } else if (v !== undefined) {
      m.set(k, v);
    }
  }
  return m;
}

/** z-order keys: fractional indexing (lexicographic strings). */
export function zBetween(a: string | undefined, b: string | undefined): string {
  return generateKeyBetween(a ?? null, b ?? null);
}
