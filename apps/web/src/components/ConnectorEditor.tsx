/** The look of the selected arrows (M8, D59): route, line, end shapes, anchors, label, colour. */
import { ALL_COLORS, ANCHORS, CAPS, capsOf, ROUTES, type Cap, type ConnectorEnd, type WidgetData } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";

const ROUTE_LABELS: Record<string, string> = { straight: "直線", elbow: "折れ線", curve: "曲線" };
const CAP_LABELS: Record<Cap, string> = { none: "なし", arrow: "矢印", "arrow-open": "矢印 (線)", dot: "丸", diamond: "ひし形", bar: "棒" };
const ANCHOR_LABELS: Record<string, string> = { auto: "自動", top: "上", right: "右", bottom: "下", left: "左" };

/** A small picture of an end shape (pointing right). */
function CapIcon({ cap }: { cap: Cap }) {
  return (
    <svg width="28" height="14" viewBox="0 0 28 14" aria-hidden>
      <path d="M2 7H22" stroke="currentColor" strokeWidth="2" />
      {cap === "arrow" && <path d="M18 2L26 7L18 12z" fill="currentColor" />}
      {cap === "arrow-open" && <path d="M19 2L26 7L19 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />}
      {cap === "dot" && <circle cx="23" cy="7" r="4" fill="currentColor" />}
      {cap === "diamond" && <path d="M17 7L22 3L27 7L22 11z" fill="currentColor" />}
      {cap === "bar" && <path d="M23 1V13" stroke="currentColor" strokeWidth="2.5" />}
    </svg>
  );
}

export function ConnectorEditor({ store, lines }: { store: BoardStore; lines: WidgetData[] }) {
  const list = lines.filter((w) => !w.locked);
  if (!list.length) return null;
  const one = list.length === 1 ? list[0]! : null;
  const same = <T,>(f: (w: WidgetData) => T) => (list.every((w) => f(w) === f(list[0]!)) ? f(list[0]!) : undefined);
  const set = (patch: (w: WidgetData) => Record<string, unknown>) => store.updateMany(list.map((w) => [w.id, { props: { ...w.props, ...patch(w) } }]));
  const route = same((w) => (w.props.route as string) ?? "straight");
  const dash = same((w) => (w.props.dash as string) ?? "solid");
  const width = same((w) => (w.props.width as number) ?? 2);
  const start = same((w) => capsOf(w.props)[0]);
  const end = same((w) => capsOf(w.props)[1]);
  /** caps written explicitly (the old `arrow` word goes away once caps are set) */
  const caps = (w: WidgetData, s: Cap, e: Cap) => {
    const { arrow: _a, ...rest } = w.props;
    void _a;
    return { ...rest, startCap: s, endCap: e };
  };
  return (
    <div className="connector-editor">
      <div className="row" role="group" aria-label="線の形">
        {ROUTES.map((r) => (
          <button key={r} className={route === r ? "on" : ""} onClick={() => set(() => ({ route: r, bend: undefined }))}>
            {ROUTE_LABELS[r]}
          </button>
        ))}
      </div>
      <div className="row" role="group" aria-label="線種と太さ">
        {(["solid", "dashed", "dotted"] as const).map((d) => (
          <button key={d} className={dash === d ? "on" : ""} onClick={() => set(() => ({ dash: d === "solid" ? undefined : d }))}>
            {{ solid: "実線", dashed: "破線", dotted: "点線" }[d]}
          </button>
        ))}
        {[1, 2, 3, 5, 8].map((n) => (
          <button key={n} className={width === n ? "on" : ""} onClick={() => set(() => ({ width: n }))} title={`太さ ${n}`} aria-label={`太さ ${n}`}>
            {n}
          </button>
        ))}
      </div>
      <label className="row">
        始点
        <span className="cap-picks" role="group" aria-label="始点の形">
          {CAPS.map((c) => (
            <button key={c} className={start === c ? "on" : ""} aria-label={`始点: ${CAP_LABELS[c]}`} title={CAP_LABELS[c]} onClick={() => store.updateMany(list.map((w) => [w.id, { props: caps(w, c, capsOf(w.props)[1]) }]))}>
              <span style={{ display: "inline-flex", transform: "scaleX(-1)" }}>
                <CapIcon cap={c} />
              </span>
            </button>
          ))}
        </span>
      </label>
      <label className="row">
        終点
        <span className="cap-picks" role="group" aria-label="終点の形">
          {CAPS.map((c) => (
            <button key={c} className={end === c ? "on" : ""} aria-label={`終点: ${CAP_LABELS[c]}`} title={CAP_LABELS[c]} onClick={() => store.updateMany(list.map((w) => [w.id, { props: caps(w, capsOf(w.props)[0], c) }]))}>
              <CapIcon cap={c} />
            </button>
          ))}
        </span>
      </label>
      {one &&
        (["from", "to"] as const).map((k) => {
          const e = one.props[k] as ConnectorEnd & { anchor?: string };
          if (!e?.id) return null;
          return (
            <label key={k} className="row">
              {k === "from" ? "始点の位置" : "終点の位置"}
              <select aria-label={k === "from" ? "始点の位置" : "終点の位置"} value={e.anchor ?? "auto"} onChange={(ev) => store.update(one.id, { props: { ...one.props, [k]: { ...e, anchor: ev.target.value === "auto" ? undefined : ev.target.value } } })}>
                {ANCHORS.map((a) => (
                  <option key={a} value={a}>
                    {ANCHOR_LABELS[a]}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      {one && (
        <label className="row">
          ラベル
          <input value={String(one.props.label ?? "")} maxLength={100} placeholder="線の中央に出す文字" onChange={(e) => store.update(one.id, { props: { ...one.props, label: e.target.value || undefined } })} />
        </label>
      )}
      <div className="row swatches" role="group" aria-label="線の色">
        {ALL_COLORS.filter((c) => c.id !== "white").map((c) => (
          <button key={c.id} className={same((w) => w.props.color) === c.strong ? "on" : ""} style={{ background: c.strong }} aria-label={`線: ${c.name}`} title={c.name} onClick={() => set(() => ({ color: c.strong }))} />
        ))}
      </div>
    </div>
  );
}
