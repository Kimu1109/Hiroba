/** Table of contents: the board's frames, in presentation order, as jump links. */
import type { WidgetData } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";
import { IconX } from "@tabler/icons-react";

export function tocFrames(store: BoardStore): WidgetData[] {
  return [...store.widgets.values()]
    .filter((w) => w.type === "frame" && w.props.showInToc !== false)
    .sort((a, b) => {
      const pa = (a.props.presentationOrder as number | undefined) ?? Infinity;
      const pb = (b.props.presentationOrder as number | undefined) ?? Infinity;
      if (pa !== pb) return pa - pb;
      // reading order: rows top to bottom (rows ~ 200px apart), then left to right
      const ra = Math.round(a.y / 200);
      const rb = Math.round(b.y / 200);
      return ra !== rb ? ra - rb : a.x - b.x;
    });
}

export function Toc({ store, onJump, onClose }: { store: BoardStore; onJump(id: string): void; onClose(): void }) {
  const frames = tocFrames(store);
  return (
    <nav className="toc" aria-label="目次">
      <div className="row-between">
        <strong>目次</strong>
        <button className="ghost" onClick={onClose} aria-label="閉じる">
          <Ico icon={IconX} />
        </button>
      </div>
      {frames.length === 0 ? (
        <p className="small muted">フレームを置くと、ここに目次ができます。</p>
      ) : (
        <ol>
          {frames.map((f) => (
            <li key={f.id}>
              <button onClick={() => onJump(f.id)}>{(f.props.title as string) || "無題のフレーム"}</button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}
