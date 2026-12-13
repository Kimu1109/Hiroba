/**
 * A readable outline of a board: frames in presentation / reading order, each
 * with the plain text of the widgets inside it. Used for the public page's
 * server-rendered HTML (search engines, link previews) and its description.
 */
import * as Y from "yjs";
import { getWidgetsMap, widgetToJSON, type WidgetData } from "./model.ts";

export interface OutlineSection {
  id: string | null; // frame id, null for widgets outside every frame
  title: string;
  texts: string[];
}

export interface Outline {
  sections: OutlineSection[];
  /** first image on the board (for link previews), e.g. "/assets/<hash>" */
  image?: string;
}

/** Frames in presentation order, else reading order (rows ~200px apart, then left to right). */
export function orderFrames<T extends { x: number; y: number; props: Record<string, unknown> }>(frames: T[]): T[] {
  return [...frames].sort((a, b) => {
    const pa = (a.props.presentationOrder as number | undefined) ?? Infinity;
    const pb = (b.props.presentationOrder as number | undefined) ?? Infinity;
    if (pa !== pb) return pa - pb;
    const ra = Math.round(a.y / 200);
    const rb = Math.round(b.y / 200);
    return ra !== rb ? ra - rb : a.x - b.x;
  });
}

const inside = (w: WidgetData, f: WidgetData) => w.x >= f.x && w.y >= f.y && w.x + w.w <= f.x + f.w && w.y + w.h <= f.y + f.h;

function richText(f: Y.XmlFragment): string {
  const out: string[] = [];
  const walk = (n: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    if (n instanceof Y.XmlText) out.push(n.toString().replace(/<[^>]*>/g, ""));
    else {
      n.toArray().forEach((c) => walk(c as Y.XmlElement | Y.XmlText));
      if (n instanceof Y.XmlElement) out.push("\n");
    }
  };
  walk(f);
  return out.join("").replace(/\n{2,}/g, "\n").trim();
}

function textOf(id: string, m: Y.Map<unknown>, w: WidgetData): string {
  const rich = m.get("rich");
  if (rich instanceof Y.XmlFragment) return richText(rich);
  const t = m.get("text");
  if (t instanceof Y.Text) return t.toString().trim();
  if (w.type === "button") return String(w.props.label ?? "");
  if (w.type === "image") return String(w.props.alt ?? "");
  if (w.type === "chat" || w.type === "calendar") return String(w.props.title ?? "");
  if (w.type === "embed") return String(w.props.url ?? "");
  if (w.type === "todo") return [String(w.props.title ?? ""), ...Object.values(w.items ?? {}).sort((a, b) => (a.order < b.order ? -1 : 1)).map((i) => i.text)].filter(Boolean).join("\n");
  if (w.type === "vote") return [String(w.props.question ?? ""), ...((w.props.options as { label: string }[] | undefined) ?? []).map((o) => o.label)].filter(Boolean).join("\n");
  void id;
  return "";
}

export function boardOutline(doc: Y.Doc): Outline {
  const ymap = getWidgetsMap(doc);
  const all: { w: WidgetData; m: Y.Map<unknown> }[] = [];
  ymap.forEach((m, id) => m instanceof Y.Map && all.push({ w: widgetToJSON(id, m), m }));
  const frames = orderFrames(all.filter((a) => a.w.type === "frame").map((a) => a.w));
  const reading = (a: WidgetData, b: WidgetData) => (Math.round(a.y / 40) - Math.round(b.y / 40)) || a.x - b.x;
  const content = all.filter((a) => a.w.type !== "frame" && a.w.type !== "connector").sort((a, b) => reading(a.w, b.w));
  const used = new Set<string>();
  const sections: OutlineSection[] = frames.map((f) => {
    const texts: string[] = [];
    for (const a of content) {
      if (used.has(a.w.id) || !inside(a.w, f)) continue;
      used.add(a.w.id);
      const t = textOf(a.w.id, a.m, a.w);
      if (t) texts.push(t);
    }
    return { id: f.id, title: String(f.props.title ?? ""), texts };
  });
  const loose = content.filter((a) => !used.has(a.w.id)).map((a) => textOf(a.w.id, a.m, a.w)).filter(Boolean);
  if (loose.length) sections.push({ id: null, title: "", texts: loose });
  const img = content.find((a) => a.w.type === "image" && /^\/assets\/[0-9a-f]{64}$/.test(String(a.w.props.src)));
  return { sections, image: img ? String(img.w.props.src) : undefined };
}
