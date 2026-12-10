/** The Tiptap editor for a rich-text widget (lazy-loaded chunk). */
import { useEffect } from "react";
import * as Y from "yjs";
import { Editor, EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { setActiveEditor } from "./richtext.tsx";

/**
 * The first editor on a page costs ~0.8 s of one-time setup (schema, plugins).
 * Pay it in the background so the first text box is ready to type into at once.
 */
export function warmUp() {
  const doc = new Y.Doc();
  const e = new Editor({
    element: document.createElement("div"),
    extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ fragment: doc.getXmlFragment("warm-up") })],
  });
  e.commands.insertContent("<h1>a</h1><p><strong>b</strong></p><ul><li>c</li></ul>");
  e.destroy();
  doc.destroy();
}

export default function RichEditor({
  fragment,
  onDone,
  onEdit,
  onHeight,
}: {
  fragment: Y.XmlFragment;
  onDone(): void;
  onEdit(): void;
  /** content height in world pixels, after each change (for growing the widget) */
  onHeight?(px: number): void;
}) {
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
    onUpdate: ({ editor, transaction }) => {
      if (!transaction.docChanged) return;
      onEdit();
      // scrollHeight is in CSS pixels before the canvas zoom, i.e. world pixels
      if (!onHeight) return;
      const dom = editor.view.dom; // read now: the editor may be closed by the next frame
      requestAnimationFrame(() => {
        if (!editor.isDestroyed && dom.isConnected) onHeight(dom.scrollHeight + 10);
      });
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
