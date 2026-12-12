/** Links between boards (M7, D53): which boards a board's buttons open. */
import * as Y from "yjs";
import { getWidgetsMap, type JumpTarget } from "./model.ts";

/** The ids of the other boards this board links to (button actions), at most `max`. */
export function boardLinksOf(doc: Y.Doc, self?: string, max = 500): string[] {
  const out = new Set<string>();
  getWidgetsMap(doc).forEach((m) => {
    if (out.size >= max || !(m instanceof Y.Map) || m.get("type") !== "button") return;
    const props = m.get("props") as { action?: JumpTarget } | Y.Map<unknown> | undefined;
    const action = props instanceof Y.Map ? (props.get("action") as JumpTarget | undefined) : props?.action;
    if (action?.kind === "openBoard" && typeof action.boardId === "string" && action.boardId !== self) out.add(action.boardId);
  });
  return [...out];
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
