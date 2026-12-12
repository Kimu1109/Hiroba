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

// ---- arrow kinds (M8, D59) ----

export const ROUTES = ["straight", "elbow", "curve"] as const;
export type Route = (typeof ROUTES)[number];
export const CAPS = ["none", "arrow", "arrow-open", "dot", "diamond", "bar"] as const;
export type Cap = (typeof CAPS)[number];
export const ANCHORS = ["auto", "top", "right", "bottom", "left"] as const;
export type Anchor = (typeof ANCHORS)[number];

/** The two end shapes; an arrow saved before M8 has `arrow: "end" | "both" | "none"` instead. */
export function capsOf(props: Record<string, unknown>): [Cap, Cap] {
  const legacy = props.arrow as string | undefined;
  const start = (props.startCap as Cap | undefined) ?? (legacy === "both" ? "arrow" : "none");
  const end = (props.endCap as Cap | undefined) ?? (legacy === "none" ? "none" : "arrow");
  return [start, end];
}

type Box = { x: number; y: number; w: number; h: number };
const sidePoint = (w: Box, side: Anchor): Pt =>
  side === "top" ? { x: w.x + w.w / 2, y: w.y } : side === "bottom" ? { x: w.x + w.w / 2, y: w.y + w.h } : side === "left" ? { x: w.x, y: w.y + w.h / 2 } : { x: w.x + w.w, y: w.y + w.h / 2 };
const SIDE_DIR: Record<string, Pt> = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

/** For elbow lines: the side facing the other end. */
function facingSide(w: Box, other: Pt): Exclude<Anchor, "auto"> {
  const c = center(w);
  const dx = other.x - c.x;
  const dy = other.y - c.y;
  return Math.abs(dx) / Math.max(1, w.w) >= Math.abs(dy) / Math.max(1, w.h) ? (dx >= 0 ? "right" : "left") : dy >= 0 ? "bottom" : "top";
}

export interface ConnectorGeometry {
  /** where the line starts and ends (the end handles) */
  a: Pt;
  b: Pt;
  /** SVG path data, drawn and clicked */
  d: string;
  /** the line as a polyline (curves sampled): bounds, the label, the low-zoom canvas */
  points: Pt[];
  /** where the label and the bend handle sit */
  mid: Pt;
  route: Route;
}

/** The whole line of a connector: ends (anchors, outlines), route and bend. */
export function connectorGeometry(c: WidgetData, widgets: Map<string, WidgetData>): ConnectorGeometry {
  const p = c.props;
  const from = (p.from as ConnectorEnd & { anchor?: Anchor }) ?? { x: 0, y: 0 };
  const to = (p.to as ConnectorEnd & { anchor?: Anchor }) ?? { x: 0, y: 0 };
  const live = (id?: string) => {
    const w = id ? widgets.get(id) : undefined;
    return w && w.type !== "connector" ? w : undefined;
  };
  const fw = live(from.id);
  const tw = live(to.id);
  const route: Route = (ROUTES as readonly string[]).includes(p.route as string) ? (p.route as Route) : "straight";
  const fc = fw ? center(fw) : from;
  const tc = tw ? center(tw) : to;
  // each end: a fixed side, the facing side (elbow lines), or where the centre line leaves the outline
  let fSide: Anchor = from.anchor && from.anchor !== "auto" && fw ? from.anchor : "auto";
  let tSide: Anchor = to.anchor && to.anchor !== "auto" && tw ? to.anchor : "auto";
  if (route === "elbow") {
    if (fw && fSide === "auto") fSide = facingSide(fw, tc);
    if (tw && tSide === "auto") tSide = facingSide(tw, fc);
  }
  const a: Pt = fw ? (fSide !== "auto" ? sidePoint(fw, fSide) : exitPoint(fw, tSide !== "auto" && tw ? sidePoint(tw, tSide) : tc)) : { x: from.x, y: from.y };
  const b: Pt = tw ? (tSide !== "auto" ? sidePoint(tw, tSide) : exitPoint(tw, fSide !== "auto" && fw ? sidePoint(fw, fSide) : fc)) : { x: to.x, y: to.y };
  const bend = typeof p.bend === "number" && Number.isFinite(p.bend) ? p.bend : undefined;

  let points: Pt[];
  let d: string;
  if (route === "elbow") {
    // which way each end leaves: its side, or the main direction for free ends
    const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    const dirA = fSide !== "auto" ? SIDE_DIR[fSide]! : horizontal ? { x: Math.sign(b.x - a.x) || 1, y: 0 } : { x: 0, y: Math.sign(b.y - a.y) || 1 };
    const dirB = tSide !== "auto" ? SIDE_DIR[tSide]! : horizontal ? { x: -(Math.sign(b.x - a.x) || 1), y: 0 } : { x: 0, y: -(Math.sign(b.y - a.y) || 1) };
    const t = bend ?? 0.5;
    if (dirA.x !== 0 && dirB.x !== 0) {
      const mx = a.x + (b.x - a.x) * t;
      points = [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b];
    } else if (dirA.y !== 0 && dirB.y !== 0) {
      const my = a.y + (b.y - a.y) * t;
      points = [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
    } else if (dirA.x !== 0) points = [a, { x: b.x, y: a.y }, b];
    else points = [a, { x: a.x, y: b.y }, b];
    d = `M${points.map((q) => `${r2(q.x)} ${r2(q.y)}`).join("L")}`;
  } else if (route === "curve") {
    // a quadratic curve bulging sideways by `bend` × the length (default a gentle 0.2)
    const k = bend ?? 0.2;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const ctrl = { x: mx - (b.y - a.y) * k * 2, y: my + (b.x - a.x) * k * 2 };
    d = `M${r2(a.x)} ${r2(a.y)}Q${r2(ctrl.x)} ${r2(ctrl.y)} ${r2(b.x)} ${r2(b.y)}`;
    points = Array.from({ length: 25 }, (_, i) => {
      const u = i / 24;
      return { x: (1 - u) ** 2 * a.x + 2 * (1 - u) * u * ctrl.x + u * u * b.x, y: (1 - u) ** 2 * a.y + 2 * (1 - u) * u * ctrl.y + u * u * b.y };
    });
  } else {
    points = [a, b];
    d = `M${r2(a.x)} ${r2(a.y)}L${r2(b.x)} ${r2(b.y)}`;
  }
  const labelAt = typeof p.labelAt === "number" && p.labelAt >= 0 && p.labelAt <= 1 ? p.labelAt : 0.5;
  return { a, b, d, points, mid: pointAlong(points, labelAt), route };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The point at fraction t (0..1) of a polyline's length. */
export function pointAlong(points: Pt[], t: number): Pt {
  const lens = points.slice(1).map((q, i) => Math.hypot(q.x - points[i]!.x, q.y - points[i]!.y));
  let left = lens.reduce((s, l) => s + l, 0) * t;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i]! || i === lens.length - 1) {
      const u = lens[i] ? Math.min(1, left / lens[i]!) : 0;
      return { x: points[i]!.x + (points[i + 1]!.x - points[i]!.x) * u, y: points[i]!.y + (points[i + 1]!.y - points[i]!.y) * u };
    }
    left -= lens[i]!;
  }
  return points[0]!;
}

/** The bend that puts an elbow's middle segment or a curve's bulge at p (for the bend handle). */
export function bendFor(g: ConnectorGeometry, p: Pt): number | null {
  const { a, b } = g;
  if (g.route === "elbow") {
    const pts = g.points;
    if (pts.length !== 4) return null;
    const vertMiddle = pts[1]!.x === pts[2]!.x;
    const t = vertMiddle ? (b.x === a.x ? 0.5 : (p.x - a.x) / (b.x - a.x)) : b.y === a.y ? 0.5 : (p.y - a.y) / (b.y - a.y);
    return Math.max(-1, Math.min(2, Math.round(t * 100) / 100));
  }
  if (g.route === "curve") {
    const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    if (!len2) return null;
    // the curve's midpoint sits halfway to the control point: bend = offset / length
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const side = ((p.x - mx) * -(b.y - a.y) + (p.y - my) * (b.x - a.x)) / len2;
    return Math.max(-1.5, Math.min(1.5, Math.round(side * 100) / 100));
  }
  return null;
}

/** Both ends of a connector in world coordinates. An end whose widget is gone stays where it was last seen. */
export function connectorPoints(c: WidgetData, widgets: Map<string, WidgetData>): [Pt, Pt] {
  const g = connectorGeometry(c, widgets);
  return [g.a, g.b];
}

/** The box around the whole line (curves and elbows included). */
export function connectorBounds(c: WidgetData, widgets: Map<string, WidgetData>): { minX: number; minY: number; maxX: number; maxY: number } {
  const pts = connectorGeometry(c, widgets).points;
  return { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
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

/** End shapes as SVG markers (one per shape and colour; markers cannot take the line's colour everywhere). */
export const CAP_MARKERS: Record<Exclude<Cap, "none">, { refX: number; body: (color: string) => string }> = {
  arrow: { refX: 9, body: (c) => `<path d="M0 0L10 5L0 10z" fill="${c}"/>` },
  "arrow-open": { refX: 9, body: (c) => `<path d="M1 1L9 5L1 9" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>` },
  dot: { refX: 5, body: (c) => `<circle cx="5" cy="5" r="3.6" fill="${c}"/>` },
  diamond: { refX: 9.5, body: (c) => `<path d="M0 5L5 1.5L10 5L5 8.5z" fill="${c}"/>` },
  bar: { refX: 5, body: (c) => `<path d="M5 0.5V9.5" stroke="${c}" stroke-width="2" stroke-linecap="round"/>` },
};

/** A marker id for an end shape in a colour (the colour must be a colour code). */
export const capMarkerId = (cap: Cap, color: string) => `cap-${cap}-${color.replace("#", "")}`;

/** `<marker>` elements for these (cap, colour) pairs. */
export function capMarkerDefs(pairs: Iterable<[Cap, string]>): string {
  const seen = new Set<string>();
  let out = "";
  for (const [cap, color] of pairs) {
    if (cap === "none" || !/^#[0-9a-f]{3,8}$/i.test(color)) continue;
    const id = capMarkerId(cap, color);
    if (seen.has(id)) continue;
    seen.add(id);
    const m = CAP_MARKERS[cap];
    out += `<marker id="${id}" viewBox="0 0 10 10" refX="${m.refX}" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse" markerUnits="strokeWidth">${m.body(color)}</marker>`;
  }
  return out;
}

/** A line colour we can put in markup (anything else becomes the default). */
export const lineColor = (c: unknown) => (typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#334155");
