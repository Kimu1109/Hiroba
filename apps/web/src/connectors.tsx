/**
 * Connectors (arrows). Each end is attached to a widget (it follows the widget)
 * or is a free point. Geometry is computed from the current widget positions
 * every render (connector-geometry.ts); the hit area is a fixed width on
 * screen whatever the zoom.
 */
import { memo } from "react";
import type { WidgetData } from "@hiroba/shared";
import { capMarkerDefs, capMarkerId, capsOf, connectorGeometry, DASH, lineColor, type Cap } from "@hiroba/shared";
import type { BoardStore } from "./store.ts";

export { connectorBox, connectorPoints, type Pt } from "@hiroba/shared";

export const ConnectorLayer = memo(function ConnectorLayer({
  store,
  version,
  selection,
}: {
  store: BoardStore;
  /** store version: re-render when widgets move */
  version: number;
  selection: Set<string>;
}) {
  void version;
  const lines = ([...store.connectorIds].map((id) => store.widgets.get(id)).filter(Boolean) as WidgetData[]).map((c) => {
    const sel = selection.has(c.id);
    // selection shows as the band around the line; the line keeps its own colour
    const color = lineColor(c.props.color);
    const [startCap, endCap] = capsOf(c.props);
    return { c, g: connectorGeometry(c, store.widgets), color, startCap, endCap, sel };
  });
  const defs = capMarkerDefs(lines.flatMap((l) => [[l.startCap, l.color] as [Cap, string], [l.endCap, l.color] as [Cap, string]]));
  return (
    <svg className="connector-layer" aria-hidden>
      {/* markers are built from validated end shapes and colour codes only */}
      <defs dangerouslySetInnerHTML={{ __html: defs }} />
      {lines.map(({ c, g, color, startCap, endCap, sel }) => {
        const width = (c.props.width as number) || 2;
        const dash = DASH[(c.props.dash as string) ?? "solid"];
        const label = typeof c.props.label === "string" ? c.props.label : "";
        return (
          <g key={c.id} data-wid={c.id} className={`connector${sel ? " sel" : ""}`}>
            <path d={g.d} className="connector-hit" />
            <path
              d={g.d}
              stroke={color}
              strokeWidth={width}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={dash ? dash.split(" ").map((n) => Number(n) * Math.max(1, width / 2)).join(" ") : undefined}
              markerStart={startCap !== "none" ? `url(#${capMarkerId(startCap, color)})` : undefined}
              markerEnd={endCap !== "none" ? `url(#${capMarkerId(endCap, color)})` : undefined}
            />
            {label && (
              <foreignObject x={g.mid.x - 120} y={g.mid.y - 16 - (sel && g.route !== "straight" ? 20 : 0)} width={240} height={32} className="connector-label-box">
                <div className="connector-label">
                  <span style={{ color }}>{label}</span>
                </div>
              </foreignObject>
            )}
          </g>
        );
      })}
    </svg>
  );
});
