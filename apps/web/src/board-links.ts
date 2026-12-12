/** Links between boards (M7, D53): resolving where a linked board opens for you, and going there. */
import { useEffect, useState } from "react";
import type { JumpTarget } from "@hiroba/shared";
import { api } from "./api.ts";
import { navigate } from "./router.ts";

export interface LinkTarget {
  title: string;
  /** inside the app: "/b/<id>" for members, "/s/<slug>" for visitors of a public page */
  path: string;
  public: boolean;
}
export type OpenBoard = Extract<JumpTarget, { kind: "openBoard" }>;

/** id → target, null when the board does not open for you (deleted, private, banned) */
const cache = new Map<string, LinkTarget | null>();
const listeners = new Set<() => void>();

export async function resolveBoards(ids: string[], fresh = false): Promise<Map<string, LinkTarget | null>> {
  const want = [...new Set(ids)].filter((id) => fresh || !cache.has(id));
  for (let i = 0; i < want.length; i += 100) {
    const { links } = await api.boardLinks(want.slice(i, i + 100));
    for (const id of want.slice(i, i + 100)) cache.set(id, links[id] ?? null);
  }
  if (want.length) listeners.forEach((l) => l());
  return new Map(ids.map((id) => [id, cache.get(id) ?? null]));
}

/** The targets of these boards, refreshed when the list changes (undefined while loading). */
export function useBoardLinks(ids: string[]): Map<string, LinkTarget | null | undefined> {
  const key = [...new Set(ids)].sort().join(",");
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    if (key) resolveBoards(key.split(",")).catch(() => {});
  }, [key]);
  return new Map(ids.map((id) => [id, cache.get(id)]));
}

/** The address of a link inside the app ("/s/top#w=f1"), or null when it does not open for you. */
export const linkPath = (t: LinkTarget, a: OpenBoard) => `${t.path}${a.widgetId ? `#w=${encodeURIComponent(a.widgetId)}` : ""}`;

/** Tell the user a link did not open (BoardView shows it as a toast). */
export const brokenLink = () =>
  window.dispatchEvent(new CustomEvent("hiroba:toast", { detail: { text: "リンク先のボードを開けません (削除されたか、見る権限がありません)", error: true } }));

/** Follow a board link. Returns false when that board does not open for you. */
export async function openBoardLink(a: OpenBoard): Promise<boolean> {
  const t = (await resolveBoards([a.boardId], true).catch(() => new Map<string, LinkTarget | null>())).get(a.boardId);
  if (!t) return false;
  navigate(linkPath(t, a));
  return true;
}
