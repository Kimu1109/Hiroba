import { useEffect, useReducer, useState } from "react";
import type { Editor } from "@tiptap/react";
import { boardHref, parseBoardUrl } from "@hiroba/shared";
import { safeHref } from "../richtext.tsx";
import { Ico, type IconType } from "../icons.tsx";
import { IconBold, IconH1, IconH2, IconItalic, IconLayoutBoard, IconLink, IconList, IconListNumbers, IconStrikethrough, IconUnlink } from "@tabler/icons-react";
import { api } from "../api.ts";
import { BASE } from "../base.ts";
import { BoardLinkDialog } from "./BoardLinkDialog.tsx";

/**
 * Formatting buttons for the open rich-text editor. They never take focus from it.
 * Links may point at web pages or at boards of this server (D69): a pasted board address
 * is kept as "/b/<id>#w=<widget>", and "ボードへのリンク" picks one from a list.
 */
export function RichTools({ editor, boardId }: { editor: Editor; boardId?: string }) {
  const [picking, setPicking] = useState(false);
  // re-render when the selection or formatting changes
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    editor.on("transaction", tick);
    return () => void editor.off("transaction", tick);
  }, [editor]);

  const btn = (icon: IconType, title: string, active: boolean, run: () => void) => (
    <button
      className={active ? "on" : ""}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()} // keep the editor focused
      onClick={run}
    >
      <Ico icon={icon} />
    </button>
  );
  const c = () => editor.chain().focus();
  return (
    <div className="row rich-tools">
      {btn(IconBold, "太字 (Ctrl+B)", editor.isActive("bold"), () => c().toggleBold().run())}
      {btn(IconItalic, "斜体 (Ctrl+I)", editor.isActive("italic"), () => c().toggleItalic().run())}
      {btn(IconStrikethrough, "取り消し線", editor.isActive("strike"), () => c().toggleStrike().run())}
      {btn(IconH1, "見出し1 (# + スペース)", editor.isActive("heading", { level: 1 }), () => c().toggleHeading({ level: 1 }).run())}
      {btn(IconH2, "見出し2 (## + スペース)", editor.isActive("heading", { level: 2 }), () => c().toggleHeading({ level: 2 }).run())}
      {btn(IconList, "箇条書き (- + スペース)", editor.isActive("bulletList"), () => c().toggleBulletList().run())}
      {btn(IconListNumbers, "番号付き (1. + スペース)", editor.isActive("orderedList"), () => c().toggleOrderedList().run())}
      {btn(editor.isActive("link") ? IconUnlink : IconLink, editor.isActive("link") ? "リンクを外す" : "リンク", editor.isActive("link"), () => {
        if (editor.isActive("link")) return c().unsetLink().run();
        const url = prompt("リンク先の URL (このサーバーのボードの URL も貼れます)", "https://");
        const board = url ? parseBoardUrl(url, BASE) : null;
        if (board?.boardId) return c().extendMarkRange("link").setLink({ href: boardHref(board.boardId, board.widgetId) }).run();
        if (board?.slug) {
          // a public page's address: keep the board's id (the address can change, the id does not)
          const widgetId = board.widgetId;
          void api.publicBoard(board.slug).then(
            (r) => editor.isDestroyed || editor.chain().focus().extendMarkRange("link").setLink({ href: boardHref(r.board.id, widgetId) }).run(),
            () => alert("その公開ページは見つかりません"),
          );
          return;
        }
        const href = safeHref(url ?? "");
        if (href) c().extendMarkRange("link").setLink({ href }).run();
        else editor.commands.focus();
      })}
      {boardId && !editor.isActive("link") && btn(IconLayoutBoard, "ボードへのリンク", false, () => setPicking(true))}
      {picking && boardId && (
        // inside .rich-tools: choosing in the dialog keeps the text box open
        <BoardLinkDialog
          selfId={boardId}
          onPick={(a) => {
            setPicking(false);
            if (!editor.isDestroyed) editor.chain().focus().extendMarkRange("link").setLink({ href: boardHref(a.boardId, a.widgetId) }).run();
          }}
          onClose={() => {
            setPicking(false);
            if (!editor.isDestroyed) editor.commands.focus();
          }}
        />
      )}
    </div>
  );
}
