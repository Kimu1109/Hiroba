/**
 * Connectors (arrows). Each end is attached to a widget (it follows the widget)
 * or is a free point. Geometry is computed from the current widget positions
 * every render (connector-geometry.ts); the hit area is a fixed width on
 * screen whatever the zoom.
 */
import { memo } from "react";
import type { WidgetData } from "@hiroba/shared";
import { connectorPoints } from "./connector-geometry.ts";
import type { BoardStore } from "./store.ts";

export { connectorBox, connectorPoints, type Pt } from "./connector-geometry.ts";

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
  const lines = [...store.connectorIds].map((id) => store.widgets.get(id)).filter(Boolean) as WidgetData[];
  return (
    <svg className="connector-layer" aria-hidden>
      <defs>
        <marker id="arrow-end" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="strokeWidth">
          <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
        </marker>
      </defs>
      {lines.map((c) => {
        const [a, b] = connectorPoints(c, store.widgets);
        const arrow = c.props.arrow as string;
        const color = (c.props.color as string) || "#334155";
        const sel = selection.has(c.id);
        const d = `M${a.x} ${a.y} L${b.x} ${b.y}`;
        return (
          <g key={c.id} data-wid={c.id} className={`connector${sel ? " sel" : ""}`}>
            <path d={d} className="connector-hit" />
            <path
              d={d}
              stroke={sel ? "#2563eb" : color}
              strokeWidth={(c.props.width as number) || 2}
              fill="none"
              strokeLinecap="round"
              markerEnd={arrow !== "none" ? "url(#arrow-end)" : undefined}
              markerStart={arrow === "both" ? "url(#arrow-end)" : undefined}
            />
          </g>
        );
      })}
    </svg>
  );
});
