/** The Tiptap editor for a rich-text widget (lazy-loaded chunk). */
import { useEffect } from "react";
import type * as Y from "yjs";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { setActiveEditor } from "./richtext.tsx";

export default function RichEditor({ fragment, onDone, onEdit }: { fragment: Y.XmlFragment; onDone(): void; onEdit(): void }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        undoRedo: false, // Yjs handles undo for collaborative content
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["http", "https", "mailto"] },
      }),
      Collaboration.configure({ fragment }),
    ],
    autofocus: "end",
    editorProps: { attributes: { class: "rich-content", "aria-label": "テキストを編集" } },
    onUpdate: ({ transaction }) => {
      if (transaction.docChanged) onEdit();
    },
    onBlur: () => {
      // a click on the formatting buttons keeps focus (they preventDefault); anything else ends editing
      setTimeout(() => {
        if (!document.activeElement?.closest(".rich-edit, .rich-tools")) onDone();
      }, 120);
    },
  });
  useEffect(() => {
    setActiveEditor(editor);
    return () => setActiveEditor(null);
  }, [editor]);
  return (
    <div
      className="rich-edit"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onDone();
      }}
    >
      <EditorContent editor={editor} />
    </div>
  );
}
