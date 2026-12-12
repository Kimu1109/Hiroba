/** Shape kind and outline for the selected shapes (M8, D57). */
import { ALL_COLORS, CALLOUT_TAILS, COMMON_SHAPES, SHAPE_KINDS, SHAPE_LABELS, shapePath, type WidgetData, type WidgetStyle } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";

const ORDER = [...COMMON_SHAPES, ...SHAPE_KINDS.filter((k) => !COMMON_SHAPES.includes(k))];
const TAIL_LABELS: Record<string, string> = { "bottom-left": "左下", "bottom-right": "右下", left: "左", right: "右" };

export function ShapeEditor({ store, shapes }: { store: BoardStore; shapes: WidgetData[] }) {
  const list = shapes.filter((w) => !w.locked);
  if (!list.length) return null;
  const same = <T,>(f: (w: WidgetData) => T) => (list.every((w) => f(w) === f(list[0]!)) ? f(list[0]!) : undefined);
  const kind = same((w) => String(w.props.shape ?? "rect"));
  const style = (k: keyof WidgetStyle) => same((w) => (w.style as WidgetStyle)[k]);
  const setProps = (patch: Record<string, unknown>) => store.updateMany(list.map((w) => [w.id, { props: { ...w.props, ...patch } }]));
  const setStyle = (k: keyof WidgetStyle, v: string | number | undefined) =>
    store.updateMany(
      list.map((w) => {
        const st = { ...w.style };
        if (v === undefined) delete st[k];
        else st[k] = v;
        return [w.id, { style: st }];
      }),
    );
  const width = style("strokeWidth") ?? (list.every((w) => w.style.strokeWidth === undefined) ? 2 : undefined);
  const opacity = style("fillOpacity") ?? (list.every((w) => w.style.fillOpacity === undefined) ? 1 : undefined);
  return (
    <div className="shape-editor">
      <div className="shape-grid" role="group" aria-label="図形の種類">
        {ORDER.map((k) => (
          <button key={k} className={kind === k ? "on" : ""} aria-label={SHAPE_LABELS[k]} title={SHAPE_LABELS[k]} onClick={() => setProps({ shape: k, ...(k === "callout" ? {} : { tail: undefined }) })}>
            <svg width="22" height="18" viewBox="-2 -2 32 26" aria-hidden>
              <path d={shapePath(k, 28, 22)} fill="currentColor" fillOpacity={0.15} stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
      {kind === "callout" && (
        <div className="row" role="group" aria-label="しっぽの向き">
          しっぽ
          {CALLOUT_TAILS.map((t) => (
            <button key={t} className={(same((w) => w.props.tail ?? "bottom-left") ?? "") === t ? "on" : ""} onClick={() => setProps({ tail: t })}>
              {TAIL_LABELS[t]}
            </button>
          ))}
        </div>
      )}
      <div className="row swatches" role="group" aria-label="枠線の色">
        {ALL_COLORS.map((c) => (
          <button key={c.id} className={style("stroke") === c.strong ? "on" : ""} style={{ background: "#fff", boxShadow: `inset 0 0 0 4px ${c.strong}` }} aria-label={`枠線: ${c.name}`} title={`枠線: ${c.name}`} onClick={() => setStyle("stroke", c.strong)} />
        ))}
      </div>
      <div className="row" role="group" aria-label="枠線の太さ">
        枠線
        {[0, 1, 2, 4, 8].map((n) => (
          <button key={n} className={width === n ? "on" : ""} onClick={() => setStyle("strokeWidth", n)} title={n === 0 ? "枠線なし" : `${n}px`}>
            {n === 0 ? "なし" : n}
          </button>
        ))}
        {(["solid", "dashed", "dotted"] as const).map((d) => (
          <button key={d} className={(style("strokeStyle") ?? "solid") === d && list.every((w) => (w.style.strokeStyle ?? "solid") === d) ? "on" : ""} onClick={() => setStyle("strokeStyle", d === "solid" ? undefined : d)}>
            {{ solid: "実線", dashed: "破線", dotted: "点線" }[d]}
          </button>
        ))}
      </div>
      <div className="row" role="group" aria-label="塗り">
        塗り
        {([
          [1, "不透明"],
          [0.5, "半透明"],
          [0, "なし"],
        ] as const).map(([o, label]) => (
          <button key={o} className={opacity === o ? "on" : ""} onClick={() => setStyle("fillOpacity", o === 1 ? undefined : o)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
