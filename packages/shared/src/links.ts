/** Links between boards (M7, D53): which boards a board's buttons and text links (M10, D69) open. */
import * as Y from "yjs";
import { getWidgetsMap, type JumpTarget } from "./model.ts";

/** A link in rich text to a board of this server (D69), kept relative: "/b/<id>" or "/b/<id>#w=<widget>". */
const BOARD_HREF = /^\/b\/([A-Za-z0-9_-]{1,64})(?:#w=([A-Za-z0-9_-]{1,64}))?$/;

/** "/b/<id>#w=<widget>" → its parts; anything else → null. */
export function parseBoardHref(href: unknown): { boardId: string; widgetId?: string } | null {
  if (typeof href !== "string") return null;
  const m = BOARD_HREF.exec(href.trim());
  return m ? { boardId: m[1]!, ...(m[2] ? { widgetId: m[2] } : {}) } : null;
}

/** The relative link to keep in a document for a board (and a widget on it). */
export const boardHref = (boardId: string, widgetId?: string) => `/b/${boardId}${widgetId ? `#w=${widgetId}` : ""}`;

/** Every link mark's href in a rich text fragment. */
export function richLinks(f: Y.XmlFragment): string[] {
  const out: string[] = [];
  const walk = (n: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    if (n instanceof Y.XmlText) {
      for (const op of n.toDelta() as { attributes?: { link?: { href?: unknown } } }[]) {
        const h = op.attributes?.link?.href;
        if (typeof h === "string") out.push(h);
      }
      return;
    }
    for (const c of n.toArray()) if (c instanceof Y.XmlElement || c instanceof Y.XmlText) walk(c);
  };
  walk(f);
  return out;
}

/** The ids of the other boards this board links to (button actions and text links), at most `max`. */
export function boardLinksOf(doc: Y.Doc, self?: string, max = 500): string[] {
  const out = new Set<string>();
  const add = (id: string | undefined) => {
    if (id && id !== self && out.size < max) out.add(id);
  };
  getWidgetsMap(doc).forEach((m) => {
    if (out.size >= max || !(m instanceof Y.Map)) return;
    const type = m.get("type");
    if (type === "button") {
      const props = m.get("props") as { action?: JumpTarget } | Y.Map<unknown> | undefined;
      const action = props instanceof Y.Map ? (props.get("action") as JumpTarget | undefined) : props?.action;
      if (action?.kind === "openBoard" && typeof action.boardId === "string") add(action.boardId);
    } else if (type === "text") {
      const rich = m.get("rich");
      if (rich instanceof Y.XmlFragment) for (const h of richLinks(rich)) add(parseBoardHref(h)?.boardId);
    }
  });
  return [...out];
}

/** Text cut into plain runs and web addresses, so plain text can show its URLs as links (D69: display only). */
export function splitLinks(text: string): { text: string; href?: string }[] {
  const out: { text: string; href?: string }[] = [];
  const re = /https?:\/\/[^\s<>"'`、。「」（）]+/gi;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // a sentence's closing punctuation is not part of the address
    const url = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: url, href: url });
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** "/b/<id>", "/b/<id>#w=<widget>", or a whole URL of this server with the base path → the link it means. */
export function parseBoardUrl(input: string, base = ""): { boardId?: string; slug?: string; widgetId?: string } | null {
  let path = input.trim();
  try {
    path = new URL(path, "http://x").pathname + new URL(path, "http://x").hash;
  } catch {
    return null;
  }
  if (base && path.startsWith(`${base}/`)) path = path.slice(base.length);
  const m = /^\/(b|s)\/([A-Za-z0-9_-]{1,64})(?:\/)?(?:#(?:.*&)?w=([A-Za-z0-9_-]{1,64}))?/.exec(path);
  if (!m) return null;
  return m[1] === "b" ? { boardId: m[2], widgetId: m[3] } : { slug: m[2]!.toLowerCase(), widgetId: m[3] };
}
