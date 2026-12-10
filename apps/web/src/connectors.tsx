/**
 * Connectors (arrows). Each end is attached to a widget (it follows the widget)
 * or is a free point. Geometry is computed from the current widget positions
 * every render, so the stored bounding box is only a hint for the guard.
 */
import { memo } from "react";
import type { ConnectorEnd, WidgetData } from "@hiroba/shared";
import type { BoardStore } from "./store.ts";

export interface Pt {
  x: number;
  y: number;
}

const center = (w: WidgetData): Pt => ({ x: w.x + w.w / 2, y: w.y + w.h / 2 });

/** Where the line from the widget's centre towards `toward` leaves its rectangle. */
function exitPoint(w: WidgetData, toward: Pt): Pt {
  const c = center(w);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx !== 0 ? w.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? w.h / 2 / Math.abs(dy) : Infinity;
  const k = Math.min(sx, sy, 1);
  return { x: c.x + dx * k, y: c.y + dy * k };
}

/** Both ends of a connector in world coordinates. */
export function connectorPoints(c: WidgetData, widgets: Map<string, WidgetData>): [Pt, Pt] {
  const from = c.props.from as ConnectorEnd;
  const to = c.props.to as ConnectorEnd;
  const fw = from.id ? widgets.get(from.id) : undefined;
  const tw = to.id ? widgets.get(to.id) : undefined;
  const fc = fw ? center(fw) : from;
  const tc = tw ? center(tw) : to;
  return [fw ? exitPoint(fw, tc) : { x: from.x, y: from.y }, tw ? exitPoint(tw, fc) : { x: to.x, y: to.y }];
}

/** Bounding box hint stored on the widget (x, y, w, h must be valid for the schema). */
export function connectorBox(a: Pt, b: Pt) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(Math.abs(a.x - b.x))), h: Math.max(1, Math.round(Math.abs(a.y - b.y))) };
}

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
