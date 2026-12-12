/**
 * Where a connector (arrow) is: computed from the current positions of the
 * widgets it is attached to, so the drawn line, the hit area, the selection
 * and the spatial index all agree (one source of truth).
 */
import type { ConnectorEnd, WidgetData } from "./model.ts";
import { shapeExit } from "./shapes.ts";

export interface Pt {
  x: number;
  y: number;
}

export const center = (w: { x: number; y: number; w: number; h: number }): Pt => ({ x: w.x + w.w / 2, y: w.y + w.h / 2 });

/** Where the line from the widget's centre towards `toward` leaves its outline (a shape's real outline, else its rectangle). */
export function exitPoint(w: { x: number; y: number; w: number; h: number; type?: string; props?: Record<string, unknown> }, toward: Pt): Pt {
  const c = center(w);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  if (w.type === "shape" && w.props?.shape && w.props.shape !== "rect") {
    const [ex, ey] = shapeExit(String(w.props.shape), w.w, w.h, dx, dy, w.props.tail as string | undefined);
    return { x: w.x + ex, y: w.y + ey };
  }
  const sx = dx !== 0 ? w.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? w.h / 2 / Math.abs(dy) : Infinity;
  const k = Math.min(sx, sy, 1);
  return { x: c.x + dx * k, y: c.y + dy * k };
}

/** Both ends of a line between two ends (each attached to a widget or a free point). */
export function endsBetween(fw: WidgetData | undefined, from: Pt, tw: WidgetData | undefined, to: Pt): [Pt, Pt] {
  const fc = fw ? center(fw) : from;
  const tc = tw ? center(tw) : to;
  return [fw ? exitPoint(fw, tc) : { x: from.x, y: from.y }, tw ? exitPoint(tw, fc) : { x: to.x, y: to.y }];
}

/** Both ends of a connector in world coordinates. An end whose widget is gone stays where it was last seen. */
export function connectorPoints(c: WidgetData, widgets: Map<string, WidgetData>): [Pt, Pt] {
  const from = c.props.from as ConnectorEnd;
  const to = c.props.to as ConnectorEnd;
  const fw = from?.id ? widgets.get(from.id) : undefined;
  const tw = to?.id ? widgets.get(to.id) : undefined;
  return endsBetween(fw?.type === "connector" ? undefined : fw, from ?? { x: 0, y: 0 }, tw?.type === "connector" ? undefined : tw, to ?? { x: 0, y: 0 });
}

/** The box of a line (x, y, w, h valid for the schema: at least 1 wide and high). */
export function connectorBox(a: Pt, b: Pt) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(Math.abs(a.x - b.x))), h: Math.max(1, Math.round(Math.abs(a.y - b.y))) };
}

/** The widget ids a connector is attached to. */
export function attachedIds(c: WidgetData): string[] {
  const out: string[] = [];
  const f = (c.props.from as ConnectorEnd | undefined)?.id;
  const t = (c.props.to as ConnectorEnd | undefined)?.id;
  if (f) out.push(f);
  if (t && t !== f) out.push(t);
  return out;
}
