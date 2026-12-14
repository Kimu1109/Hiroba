/** Table of contents: the board's frames, in presentation order, as jump links. Editors can reorder them. */
import type { WidgetData } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";
import { BoardLinks } from "./BoardLinks.tsx";
import { IconChevronDown, IconChevronUp, IconPresentation, IconX } from "@tabler/icons-react";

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

/** Give every listed frame its position as presentationOrder (one change, so one undo step). */
function saveOrder(store: BoardStore, frames: WidgetData[]) {
  store.updateMany(frames.map((f, i) => [f.id, { props: { ...f.props, presentationOrder: i } }]));
}

export function Toc({
  store,
  onJump,
  onClose,
  canReorder = false,
  onPresent,
  boardId,
  newReplies,
  onReplies,
}: {
  boardId?: string;
  store: BoardStore;
  onJump(id: string): void;
  onClose(): void;
  canReorder?: boolean;
  onPresent?(index: number): void;
  /** new replies since the last visit (M11, D77), and where to see them */
  newReplies?: number;
  onReplies?(): void;
}) {
  const frames = tocFrames(store);
  const custom = frames.some((f) => typeof f.props.presentationOrder === "number");
  const move = (i: number, d: -1 | 1) => {
    const next = [...frames];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    saveOrder(store, next);
  };
  const resetOrder = () =>
    store.updateMany(
      frames.map((f) => {
        const { presentationOrder: _drop, ...props } = f.props;
        void _drop;
        return [f.id, { props }];
      }),
    );

  return (
    <nav className="toc" aria-label="目次">
      <div className="row-between">
        <strong>目次</strong>
        {!!newReplies && (
          <button className="small toc-new" onClick={onReplies}>
            新しい返信 {newReplies}
          </button>
        )}
        <button className="ghost" onClick={onClose} aria-label="閉じる">
          <Ico icon={IconX} />
        </button>
      </div>
      {frames.length === 0 ? (
        <p className="small muted">フレームを置くと、ここに目次ができます。プレゼンではフレームが 1 枚ずつのスライドになります。</p>
      ) : (
        <>
          <ol>
            {frames.map((f, i) => (
              <li key={f.id} className="toc-item">
                <button className="toc-jump" onClick={() => onJump(f.id)}>
                  {(f.props.title as string) || "無題のフレーム"}
                </button>
                {onPresent && (
                  <button className="toc-btn" onClick={() => onPresent(i)} aria-label={`${i + 1} 枚目からプレゼン`} title="ここからプレゼン">
                    <Ico icon={IconPresentation} size={16} />
                  </button>
                )}
                {canReorder && (
                  <>
                    <button className="toc-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`「${(f.props.title as string) || "無題"}」を上へ`}>
                      <Ico icon={IconChevronUp} size={16} />
                    </button>
                    <button className="toc-btn" onClick={() => move(i, 1)} disabled={i === frames.length - 1} aria-label={`「${(f.props.title as string) || "無題"}」を下へ`}>
                      <Ico icon={IconChevronDown} size={16} />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ol>
          {canReorder && custom && (
            <button className="small toc-reset" onClick={resetOrder}>
              置いた位置の順に戻す
            </button>
          )}
        </>
      )}
      {boardId && <BoardLinks boardId={boardId} store={store} onJump={onJump} />}
    </nav>
  );
}
