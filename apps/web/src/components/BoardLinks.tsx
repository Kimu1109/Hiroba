/**
 * The board's place in the web of boards (M7, D53): the boards its buttons
 * open (broken ones marked) and the boards that link here. Shown under the
 * table of contents.
 */
import { useEffect, useState } from "react";
import * as Y from "yjs";
import { getWidgetsMap, parseBoardHref, richLinks, type JumpTarget } from "@hiroba/shared";
import { IconArrowNarrowLeft, IconArrowNarrowRight, IconLinkOff } from "@tabler/icons-react";
import { api } from "../api.ts";
import { linkPath, useBoardLinks, type LinkTarget, type OpenBoard } from "../board-links.ts";
import { linkProps } from "../router.ts";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";

export function BoardLinks({ boardId, store, onJump }: { boardId: string; store: BoardStore; onJump(widgetId: string): void }) {
  const out = [...store.widgets.values()]
    .filter((w) => w.type === "button" && (w.props.action as JumpTarget | undefined)?.kind === "openBoard")
    .map((w) => ({ id: w.id, label: String(w.props.label ?? ""), action: w.props.action as OpenBoard }));
  // links in text widgets count too (D69)
  for (const w of store.widgets.values()) {
    if (w.type !== "text") continue;
    const rich = (getWidgetsMap(store.doc).get(w.id) as Y.Map<unknown> | undefined)?.get("rich");
    if (!(rich instanceof Y.XmlFragment)) continue;
    for (const h of richLinks(rich)) {
      const b = parseBoardHref(h);
      if (b && b.boardId !== boardId && !out.some((o) => o.action.boardId === b.boardId && o.action.widgetId === b.widgetId))
        out.push({ id: w.id, label: "テキストのリンク", action: { kind: "openBoard", ...b } as OpenBoard });
    }
  }
  const targets = useBoardLinks(out.map((o) => o.action.boardId));
  const [incoming, setIncoming] = useState<(LinkTarget & { id: string })[] | null>(null);
  useEffect(() => {
    let live = true;
    api.backlinks(boardId).then(
      (r) => live && setIncoming(r.boards),
      () => live && setIncoming([]),
    );
    return () => {
      live = false;
    };
  }, [boardId]);

  if (!out.length && !incoming?.length) return null;
  return (
    <div className="board-links">
      {out.length > 0 && (
        <>
          <strong className="small">このボードからのリンク</strong>
          <ul>
            {out.map((o) => {
              const t = targets.get(o.action.boardId);
              return (
                <li key={o.id}>
                  {t ? (
                    <a {...linkProps(linkPath(t, o.action))}>
                      <Ico icon={IconArrowNarrowRight} size={14} />
                      {t.title || "無題のボード"}
                    </a>
                  ) : (
                    <button className="link-broken" onClick={() => onJump(o.id)} title="ボタンの場所へ移動">
                      <Ico icon={IconLinkOff} size={14} />
                      {t === null ? "リンク切れ" : "確認中…"} ({o.label || "ボタン"})
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!!incoming?.length && (
        <>
          <strong className="small">このボードへのリンク</strong>
          <ul>
            {incoming.map((b) => (
              <li key={b.id}>
                <a {...linkProps(b.path)}>
                  <Ico icon={IconArrowNarrowLeft} size={14} />
                  {b.title || "無題のボード"}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
