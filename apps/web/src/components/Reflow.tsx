/**
 * Phone layout for public pages (D17): the board's frames one after another,
 * like an article. A frame is shown scaled to the screen width; when that
 * would make text smaller than ~12px, its widgets are stacked in one column
 * instead. Jump buttons scroll to the frame they point at.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { JumpTarget, WidgetData } from "@hiroba/shared";
import { orderFrames } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";
import { StoreContext } from "../richtext.tsx";
import { WidgetView } from "../widgets.tsx";
import { brokenLink, openBoardLink } from "../board-links.ts";

const noop = () => {};
const MIN_SCALE = 0.75; // 16px text * 0.75 = 12px
const inside = (w: WidgetData, f: WidgetData) => w.x >= f.x && w.y >= f.y && w.x + w.w <= f.x + f.w && w.y + w.h <= f.y + f.h;
const reading = (a: WidgetData, b: WidgetData) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x;

export function Reflow({ store, assetsUrl, onOpenUrl }: { store: BoardStore; assetsUrl: string; onOpenUrl(url: string): void }) {
  useSyncExternalStore(
    (l) => store.subscribe(l),
    () => store.version,
  );
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 24));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const all = [...store.widgets.values()];
  const frames = orderFrames(all.filter((w) => w.type === "frame" && w.props.showInToc !== false));
  const content = all.filter((w) => w.type !== "frame" && w.type !== "connector");
  const used = new Set<string>();
  const sections = frames.map((f) => {
    const items = content.filter((w) => !used.has(w.id) && inside(w, f)).sort(reading);
    items.forEach((w) => used.add(w.id));
    return { frame: f, items };
  });
  const rest = content.filter((w) => !used.has(w.id)).sort(reading);
  const frameOf = (id: string) => sections.find((s) => s.frame.id === id || s.items.some((w) => w.id === id))?.frame.id;

  const jump = (a: JumpTarget) => {
    if (a.kind === "openUrl") return onOpenUrl(a.url);
    if (a.kind === "openBoard") return void openBoardLink(a).then((ok) => ok || brokenLink());
    const target =
      a.kind === "jumpToWidget" ? frameOf(a.widgetId) : sections.find((s) => a.x >= s.frame.x && a.y >= s.frame.y && a.x <= s.frame.x + s.frame.w && a.y <= s.frame.y + s.frame.h)?.frame.id;
    if (target) document.getElementById(`reflow-${target}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const onClick = (e: React.MouseEvent) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-wid]")?.dataset.wid;
    const w = id ? store.widgets.get(id) : undefined;
    if (w?.type === "button") jump(w.props.action as JumpTarget);
  };

  const view = (w: WidgetData, scale: number) => (
    <WidgetView key={w.id} w={w} selected={false} editing={false} onTextChange={noop} onEditEnd={noop} imageScale={scale * (window.devicePixelRatio || 1)} assetsUrl={assetsUrl} />
  );

  /** One widget on its own, scaled down only if wider than the screen. */
  const single = (w: WidgetData) => {
    const k = Math.min(1, width / w.w);
    return (
      <div key={w.id} className="reflow-item" style={{ height: w.h * k, width: w.w * k }}>
        <div style={{ transform: `scale(${k}) translate(${-w.x}px, ${-w.y}px)`, transformOrigin: "0 0" }}>{view(w, k)}</div>
      </div>
    );
  };

  return (
    <StoreContext.Provider value={store}>
      <div className="reflow" ref={ref} onClick={onClick}>
        {sections.length > 1 && (
          <nav className="reflow-toc" aria-label="目次">
            {sections.map((s) => (
              <a key={s.frame.id} href={`#reflow-${s.frame.id}`} onClick={(e) => (e.preventDefault(), jump({ kind: "jumpToWidget", widgetId: s.frame.id }))}>
                {(s.frame.props.title as string) || "無題"}
              </a>
            ))}
          </nav>
        )}
        {sections.map(({ frame, items }) => {
          const k = Math.min(1, width / frame.w);
          return (
            <section key={frame.id} id={`reflow-${frame.id}`} className="reflow-section">
              <h2>{(frame.props.title as string) || "無題"}</h2>
              {k >= MIN_SCALE ? (
                // the whole frame, scaled to the screen
                <div className="reflow-frame" style={{ height: frame.h * k }}>
                  <div style={{ transform: `scale(${k}) translate(${-frame.x}px, ${-frame.y}px)`, transformOrigin: "0 0" }}>{items.map((w) => view(w, k))}</div>
                </div>
              ) : (
                // too small to read: one column, top to bottom
                <div className="reflow-column">{items.map(single)}</div>
              )}
            </section>
          );
        })}
        {rest.length > 0 && (
          <section className="reflow-section">
            {sections.length > 0 && <h2>その他</h2>}
            <div className="reflow-column">{rest.map(single)}</div>
          </section>
        )}
        {all.length === 0 && <p className="muted">まだ何も置かれていません。</p>}
      </div>
    </StoreContext.Provider>
  );
}
