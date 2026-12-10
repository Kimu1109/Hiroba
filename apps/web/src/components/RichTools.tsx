import { useEffect, useReducer } from "react";
import type { Editor } from "@tiptap/react";
import { safeHref } from "../richtext.tsx";
import { Ico, type IconType } from "../icons.tsx";
import { IconBold, IconH1, IconH2, IconItalic, IconLink, IconList, IconListNumbers, IconStrikethrough, IconUnlink } from "@tabler/icons-react";

/** Formatting buttons for the open rich-text editor. They never take focus from it. */
export function RichTools({ editor }: { editor: Editor }) {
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
        const url = prompt("リンク先の URL", "https://");
        const href = safeHref(url ?? "");
        if (href) c().extendMarkRange("link").setLink({ href }).run();
        else editor.commands.focus();
      })}
    </div>
  );
}
