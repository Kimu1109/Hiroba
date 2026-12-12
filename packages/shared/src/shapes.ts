/**
 * Shape kinds (M8, D57). Each kind is one outline, given as a polygon in the
 * unit square (curves are sampled finely). From it come the SVG path that is
 * drawn, the area that is clicked, where arrows meet the outline, and the
 * box the text sits in — so all of them agree, in the editor and in the
 * static export.
 */

export const SHAPE_KINDS = [
  "rect",
  "rounded",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "octagon",
  "parallelogram",
  "trapezoid",
  "star",
  "heart",
  "callout",
  "cylinder",
  "arrow-right",
  "arrow-left",
  "arrow-up",
  "arrow-down",
  "cloud",
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rect: "四角",
  rounded: "角丸四角",
  ellipse: "楕円",
  diamond: "ひし形",
  triangle: "三角形",
  hexagon: "六角形",
  octagon: "八角形",
  parallelogram: "平行四辺形",
  trapezoid: "台形",
  star: "星",
  heart: "ハート",
  callout: "吹き出し",
  cylinder: "円柱",
  "arrow-right": "右矢印",
  "arrow-left": "左矢印",
  "arrow-up": "上矢印",
  "arrow-down": "下矢印",
  cloud: "雲",
};
/** shown first in the picker */
export const COMMON_SHAPES: readonly ShapeKind[] = ["rect", "rounded", "ellipse", "diamond", "triangle", "callout"];

export const CALLOUT_TAILS = ["bottom-left", "bottom-right", "left", "right"] as const;
export type CalloutTail = (typeof CALLOUT_TAILS)[number];

type P = [number, number];

const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n: number): P[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as P;
  });

/** The outline in pixels (w × h), clockwise from the top. */
export function shapePolygon(kind: string, w: number, h: number, tail: string = "bottom-left"): P[] {
  const s = (pts: P[]) => pts.map(([x, y]) => [x * w, y * h] as P);
  switch (kind) {
    case "rounded": {
      const r = Math.min(w, h) * 0.18;
      return [
        ...arc(w - r, r, r, r, -Math.PI / 2, 0, 6),
        ...arc(w - r, h - r, r, r, 0, Math.PI / 2, 6),
        ...arc(r, h - r, r, r, Math.PI / 2, Math.PI, 6),
        ...arc(r, r, r, r, Math.PI, Math.PI * 1.5, 6),
      ];
    }
    case "ellipse":
      return arc(w / 2, h / 2, w / 2, h / 2, -Math.PI / 2, Math.PI * 1.5, 64).slice(0, -1);
    case "diamond":
      return s([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]);
    case "triangle":
      return s([[0.5, 0], [1, 1], [0, 1]]);
    case "hexagon":
      return s([[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]]);
    case "octagon": {
      const k = 0.29;
      return s([[k, 0], [1 - k, 0], [1, k], [1, 1 - k], [1 - k, 1], [k, 1], [0, 1 - k], [0, k]]);
    }
    case "parallelogram":
      return s([[0.2, 0], [1, 0], [0.8, 1], [0, 1]]);
    case "trapezoid":
      return s([[0.2, 0], [0.8, 0], [1, 1], [0, 1]]);
    case "star": {
      const pts: P[] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const r = i % 2 === 0 ? 0.5 : 0.2;
        pts.push([0.5 + r * Math.cos(a), 0.53 + r * Math.sin(a) * 1.05]);
      }
      return s(pts);
    }
    case "heart": {
      const pts: P[] = [];
      for (let i = 0; i < 72; i++) {
        const t = (i / 72) * Math.PI * 2;
        const x = 16 * Math.sin(t) ** 3;
        const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
        pts.push([0.5 + x / 34, 0.42 - y / 32]);
      }
      return s(pts);
    }
    case "callout": {
      // a rounded body with a tail; the body leaves room for the tail on its side
      const side = tail === "left" || tail === "right";
      const bx0 = tail === "left" ? 0.12 : 0;
      const bx1 = tail === "right" ? 0.88 : 1;
      const by1 = side ? 1 : 0.8;
      const r = Math.min(w, h) * 0.1;
      const X0 = bx0 * w;
      const X1 = bx1 * w;
      const Y1 = by1 * h;
      const body: P[] = [
        ...arc(X1 - r, r, r, r, -Math.PI / 2, 0, 4),
        ...arc(X1 - r, Y1 - r, r, r, 0, Math.PI / 2, 4),
        ...arc(X0 + r, Y1 - r, r, r, Math.PI / 2, Math.PI, 4),
        ...arc(X0 + r, r, r, r, Math.PI, Math.PI * 1.5, 4),
      ];
      // insert the tail between the right corners (right), bottom corners (bottom-*) or left corners (left)
      const at = tail === "right" ? 5 : tail === "left" ? 15 : 10;
      const t: P[] =
        tail === "right"
          ? [[X1, h * 0.55], [w, h * 0.75], [X1, h * 0.7]]
          : tail === "left"
            ? [[X0, h * 0.7], [0, h * 0.75], [X0, h * 0.55]]
            : tail === "bottom-right"
              ? [[w * 0.8, Y1], [w * 0.85, h], [w * 0.65, Y1]]
              : [[w * 0.35, Y1], [w * 0.15, h], [w * 0.2, Y1]];
      return [...body.slice(0, at), ...t, ...body.slice(at)];
    }
    case "cylinder": {
      const e = Math.min(h * 0.15, w * 0.3);
      return [...arc(w / 2, e, w / 2, e, Math.PI, Math.PI * 2, 24), ...arc(w / 2, h - e, w / 2, e, 0, Math.PI, 24)];
    }
    case "arrow-right":
      return s([[0, 0.25], [0.6, 0.25], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.75], [0, 0.75]]);
    case "arrow-left":
      return s([[1, 0.25], [1, 0.75], [0.4, 0.75], [0.4, 1], [0, 0.5], [0.4, 0], [0.4, 0.25]]);
    case "arrow-up":
      return s([[0.5, 0], [1, 0.4], [0.75, 0.4], [0.75, 1], [0.25, 1], [0.25, 0.4], [0, 0.4]]);
    case "arrow-down":
      return s([[0.25, 0], [0.75, 0], [0.75, 0.6], [1, 0.6], [0.5, 1], [0, 0.6], [0.25, 0.6]]);
    case "cloud": {
      const pts: P[] = [];
      const n = 120;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const bump = 0.86 + 0.14 * Math.abs(Math.sin(a * 4.5));
        pts.push([0.5 + 0.5 * bump * Math.cos(a), 0.5 + 0.5 * bump * Math.sin(a)]);
      }
      return s(pts);
    }
    default:
      return s([[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** SVG path data for the shape (w × h). The cylinder gets its top rim as a second subpath. */
export function shapePath(kind: string, w: number, h: number, tail?: string): string {
  if (kind === "rect") return `M0 0H${r1(w)}V${r1(h)}H0Z`;
  const pts = shapePolygon(kind, w, h, tail);
  let d = `M${pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join("L")}Z`;
  if (kind === "cylinder") {
    const e = Math.min(h * 0.15, w * 0.3);
    d += `M0 ${r1(e)}` + arc(w / 2, e, w / 2, e, Math.PI, 0, 24).map(([x, y]) => `L${r1(x)} ${r1(y)}`).join("");
  }
  return d;
}

/** Where the text goes inside the shape, as fractions of the box: [x, y, w, h]. */
export function shapeTextBox(kind: string, tail?: string): [number, number, number, number] {
  switch (kind) {
    case "ellipse":
    case "cloud":
      return [0.15, 0.15, 0.7, 0.7];
    case "diamond":
      return [0.25, 0.25, 0.5, 0.5];
    case "triangle":
      return [0.25, 0.45, 0.5, 0.5];
    case "hexagon":
    case "octagon":
      return [0.15, 0.1, 0.7, 0.8];
    case "parallelogram":
    case "trapezoid":
      return [0.2, 0.05, 0.6, 0.9];
    case "star":
      return [0.32, 0.38, 0.36, 0.34];
    case "heart":
      return [0.22, 0.15, 0.56, 0.45];
    case "callout":
      return tail === "left" ? [0.16, 0.05, 0.8, 0.9] : tail === "right" ? [0.04, 0.05, 0.8, 0.9] : [0.04, 0.05, 0.92, 0.7];
    case "cylinder":
      return [0.05, 0.3, 0.9, 0.6];
    case "arrow-right":
      return [0.05, 0.27, 0.6, 0.46];
    case "arrow-left":
      return [0.35, 0.27, 0.6, 0.46];
    case "arrow-up":
      return [0.27, 0.4, 0.46, 0.55];
    case "arrow-down":
      return [0.27, 0.05, 0.46, 0.55];
    default:
      return [0.04, 0.04, 0.92, 0.92];
  }
}

/** Is the point (relative to the shape's top-left) inside the outline? */
export function insideShape(kind: string, w: number, h: number, x: number, y: number, tail?: string): boolean {
  if (kind === "rect") return x >= 0 && y >= 0 && x <= w && y <= h;
  const pts = shapePolygon(kind, w, h, tail);
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Where the ray from the shape's centre towards `dir` (relative, any length)
 * leaves the outline; relative to the shape's top-left. The farthest crossing
 * wins, so concave outlines (star, heart, cloud) still give a point on the edge.
 */
export function shapeExit(kind: string, w: number, h: number, dx: number, dy: number, tail?: string): [number, number] {
  const cx = w / 2;
  const cy = h / 2;
  if (dx === 0 && dy === 0) return [cx, cy];
  const pts = shapePolygon(kind, w, h, tail);
  let best = -1;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x1, y1] = pts[j]!;
    const [x2, y2] = pts[i]!;
    // solve centre + t·d = p1 + u·(p2 - p1)
    const ex = x2 - x1;
    const ey = y2 - y1;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((x1 - cx) * ey - (y1 - cy) * ex) / den;
    const u = ((x1 - cx) * dy - (y1 - cy) * dx) / den;
    if (t > 0 && u >= 0 && u <= 1 && t > best) best = t;
  }
  if (best < 0) return [cx, cy];
  return [cx + dx * best, cy + dy * best];
}
