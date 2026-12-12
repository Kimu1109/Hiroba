import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { checkWidgetSchema, connectorPoints, createWidgetMap, getWidgetsMap, insideShape, renderStaticSite, SHAPE_KINDS, shapeExit, shapePath, shapePolygon, shapeTextBox, type WidgetData } from "../src/index.ts";

const base = { rotation: 0, z: "a0", locked: false, style: {}, v: 1, createdBy: "u", createdAt: 1, updatedBy: "u", updatedAt: 1 };

describe("shapes (D57)", () => {
  it("has 18 kinds, each with a closed outline, a path and a text box inside the shape", () => {
    expect(SHAPE_KINDS).toHaveLength(18);
    for (const k of SHAPE_KINDS) {
      const pts = shapePolygon(k, 200, 100);
      expect(pts.length, k).toBeGreaterThanOrEqual(3);
      for (const [x, y] of pts) {
        expect(x, k).toBeGreaterThanOrEqual(-0.01);
        expect(x, k).toBeLessThanOrEqual(200.01);
        expect(y, k).toBeGreaterThanOrEqual(-0.01);
        expect(y, k).toBeLessThanOrEqual(100.01);
      }
      expect(shapePath(k, 200, 100)).toMatch(/^M[\d. ]+[LH]/);
      // the centre of the text box is inside the outline (text sits on the shape)
      const [bx, by, bw, bh] = shapeTextBox(k);
      expect(insideShape(k, 200, 100, (bx + bw / 2) * 200, (by + bh / 2) * 100), k).toBe(true);
      expect(checkWidgetSchema({ id: "s", type: "shape", x: 0, y: 0, w: 200, h: 100, ...base, props: { shape: k } })).toBeNull();
    }
    expect(checkWidgetSchema({ id: "s", type: "shape", x: 0, y: 0, w: 200, h: 100, ...base, props: { shape: "pentagram" } })).not.toBeNull();
  });

  it("is clicked inside its outline only", () => {
    expect(insideShape("triangle", 100, 100, 5, 5)).toBe(false); // the empty top-left corner
    expect(insideShape("triangle", 100, 100, 50, 80)).toBe(true);
    expect(insideShape("ellipse", 100, 100, 3, 3)).toBe(false);
    expect(insideShape("diamond", 100, 100, 50, 50)).toBe(true);
  });

  it("meets arrows on its outline", () => {
    // towards the right: a diamond's tip, a triangle's slanted side
    expect(shapeExit("diamond", 100, 100, 1, 0)).toEqual([100, 50]);
    const [tx, ty] = shapeExit("triangle", 100, 100, 1, 0);
    expect(ty).toBe(50);
    expect(tx).toBeCloseTo(75);
    // an arrow to a diamond ends on its edge, not on its bounding box
    const w = (id: string, over: Partial<WidgetData>) => ({ id, type: "shape", x: 0, y: 0, w: 100, h: 100, ...base, props: {}, ...over }) as WidgetData;
    const widgets = new Map([
      ["a", w("a", { props: { shape: "rect" } })],
      ["b", w("b", { x: 300, y: 0, props: { shape: "diamond" } })],
    ]);
    const [, end] = connectorPoints(w("c", { type: "connector", props: { from: { id: "a", x: 0, y: 0 }, to: { id: "b", x: 0, y: 0 } } }), widgets);
    expect(end).toEqual({ x: 300, y: 50 });
  });

  it("looks the same in the static site", () => {
    const doc = new Y.Doc();
    getWidgetsMap(doc).set("h", createWidgetMap({ type: "shape", x: 0, y: 0, w: 200, h: 100, ...base, text: "ハート", style: { fill: "#fecaca", strokeStyle: "dashed", strokeWidth: 4 }, props: { shape: "heart" } } as Omit<WidgetData, "id">));
    const { html } = renderStaticSite(doc, { title: "t", imagePath: () => null });
    expect(html).toContain(`d="${shapePath("heart", 200, 100)}"`);
    expect(html).toContain('stroke-dasharray="16 12"');
    expect(html).toContain("ハート");
  });
});
