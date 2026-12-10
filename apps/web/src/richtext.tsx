/**
 * Rich text for text widgets.
 *
 * Content lives in a Y.XmlFragment (y-prosemirror layout) so concurrent edits
 * merge. Not editing: the fragment is rendered straight to React elements,
 * cheap enough for hundreds of widgets, and safe: only known node and mark
 * names become elements, links must be http(s)/mailto, no innerHTML.
 * Editing: a Tiptap editor bound to the fragment is mounted for that widget only.
 */
import { createContext, lazy, useContext, useSyncExternalStore, type ReactNode } from "react";
import * as Y from "yjs";
import type { Editor } from "@tiptap/react";
import type { BoardStore } from "./store.ts";

/** The board store, for widgets that need their live Yjs types. */
export const StoreContext = createContext<BoardStore | null>(null);

// ---- static rendering ----

const BLOCKS: Record<string, string> = {
  paragraph: "p",
  bulletList: "ul",
  orderedList: "ol",
  listItem: "li",
  blockquote: "blockquote",
  horizontalRule: "hr",
  hardBreak: "br",
};

export const safeHref = (href: unknown) => (typeof href === "string" && /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : undefined);

function renderText(t: Y.XmlText, key: string): ReactNode[] {
  return (t.toDelta() as { insert: unknown; attributes?: Record<string, Record<string, unknown>> }[]).map((op, i) => {
    let node: ReactNode = typeof op.insert === "string" ? op.insert : "";
    const a = op.attributes ?? {};
    if (a.code) node = <code>{node}</code>;
    if (a.bold) node = <strong>{node}</strong>;
    if (a.italic) node = <em>{node}</em>;
    if (a.underline) node = <u>{node}</u>;
    if (a.strike) node = <s>{node}</s>;
    const href = safeHref(a.link?.href);
    if (href) node = <a href={href} target="_blank" rel="noopener noreferrer nofollow">{node}</a>;
    return <span key={`${key}.${i}`}>{node}</span>;
  });
}

function renderNode(n: Y.XmlElement | Y.XmlText, key: string): ReactNode {
  if (n instanceof Y.XmlText) return renderText(n, key);
  const children = n.toArray().map((c, i) => renderNode(c as Y.XmlElement | Y.XmlText, `${key}.${i}`));
  if (n.nodeName === "heading") {
    const level = Math.min(3, Math.max(1, Number(n.getAttribute("level")) || 1));
    const H = `h${level}` as "h1" | "h2" | "h3";
    return <H key={key}>{children}</H>;
  }
  if (n.nodeName === "codeBlock") return <pre key={key}><code>{children}</code></pre>;
  const tag = BLOCKS[n.nodeName];
  if (!tag) return <div key={key}>{children}</div>; // unknown node: keep its text, drop its meaning
  if (tag === "hr" || tag === "br") {
    const T = tag;
    return <T key={key} />;
  }
  const T = tag as "p";
  return <T key={key}>{children}</T>;
}

export function RichView({ fragment }: { fragment: Y.XmlFragment }) {
  return <>{fragment.toArray().map((c, i) => renderNode(c as Y.XmlElement | Y.XmlText, String(i)))}</>;
}

// ---- editing ----

/** The editor currently open on the board (for the inspector's formatting buttons). */
let active: Editor | null = null;
const listeners = new Set<() => void>();
export const setActiveEditor = (e: Editor | null) => {
  active = e;
  listeners.forEach((l) => l());
};
export function useActiveEditor(): Editor | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => active,
  );
}

/** Tiptap is only downloaded when someone starts editing rich text. */
export const RichEditor = lazy(() => import("./rich-editor.tsx"));

export function useStore() {
  return useContext(StoreContext);
}
