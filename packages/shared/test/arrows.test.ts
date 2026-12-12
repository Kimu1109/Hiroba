import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { bendFor, capsOf, checkWidgetSchema, connectorBounds, connectorGeometry, createWidgetMap, getWidgetsMap, renderStaticSite, type WidgetData } from "../src/index.ts";

const base = { rotation: 0, z: "a0", locked: false, style: {}, v: 1, createdBy: "u", createdAt: 1, updatedBy: "u", updatedAt: 1 };
const box = (id: string, x: number, y: number): WidgetData => ({ id, type: "sticky", x, y, w: 100, h: 100, ...base, props: {} }) as WidgetData;
const line = (props: Record<string, unknown>): WidgetData =>
  ({ id: "c", type: "connector", x: 0, y: 0, w: 1, h: 1, ...base, props: { from: { id: "a", x: 0, y: 0 }, to: { id: "b", x: 0, y: 0 }, color: "#334155", width: 2, ...props } }) as WidgetData;
const widgets = new Map([
  ["a", box("a", 0, 0)],
  ["b", box("b", 400, 300)],
]);

describe("arrow kinds (D59)", () => {
  it("read old arrows as end shapes", () => {
    expect(capsOf({ arrow: "end" })).toEqual(["none", "arrow"]);
    expect(capsOf({ arrow: "both" })).toEqual(["arrow", "arrow"]);
    expect(capsOf({ arrow: "none" })).toEqual(["none", "none"]);
    expect(capsOf({ startCap: "dot", endCap: "diamond" })).toEqual(["dot", "diamond"]);
    expect(capsOf({})).toEqual(["none", "arrow"]);
  });

  it("accept the new options and refuse others", () => {
    const ok = line({ route: "elbow", dash: "dashed", startCap: "dot", endCap: "arrow-open", label: "はい", labelAt: 0.3, from: { id: "a", x: 0, y: 0, anchor: "right" } });
    expect(checkWidgetSchema(ok)).toBeNull();
    expect(checkWidgetSchema(line({ route: "zigzag" }))).not.toBeNull();
    expect(checkWidgetSchema(line({ endCap: "skull" }))).not.toBeNull();
    expect(checkWidgetSchema(line({ color: 'red" onload="x' }))).not.toBeNull();
  });

  it("route elbow lines at right angles between the facing sides", () => {
    const g = connectorGeometry(line({ route: "elbow" }), widgets);
    expect(g.a).toEqual({ x: 100, y: 50 }); // a's right side
    expect(g.b).toEqual({ x: 400, y: 350 }); // b's left side
    expect(g.points).toEqual([{ x: 100, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 350 }, { x: 400, y: 350 }]);
    for (let i = 1; i < g.points.length; i++) expect(g.points[i]!.x === g.points[i - 1]!.x || g.points[i]!.y === g.points[i - 1]!.y).toBe(true);
    // the bend moves the middle segment, and the bend handle gives it back
    const bent = connectorGeometry(line({ route: "elbow", bend: 0.25 }), widgets);
    expect(bent.points[1]!.x).toBe(175);
    expect(bendFor(g, { x: 175, y: 200 })).toBe(0.25);
  });

  it("put fixed anchors on the side's middle", () => {
    const g = connectorGeometry(line({ from: { id: "a", x: 0, y: 0, anchor: "bottom" }, to: { id: "b", x: 0, y: 0, anchor: "top" } }), widgets);
    expect(g.a).toEqual({ x: 50, y: 100 });
    expect(g.b).toEqual({ x: 450, y: 300 });
  });

  it("bulge curves sideways, and index them by the whole curve", () => {
    const straight = connectorBounds(line({}), widgets);
    const curved = connectorBounds(line({ route: "curve", bend: 0.5 }), widgets);
    expect(curved.minY < straight.minY || curved.maxY > straight.maxY || curved.minX < straight.minX || curved.maxX > straight.maxX).toBe(true);
    const g = connectorGeometry(line({ route: "curve" }), widgets);
    expect(g.d).toMatch(/^M[\d. -]+Q/);
  });

  it("look the same in the static site", () => {
    const doc = new Y.Doc();
    const ws = getWidgetsMap(doc);
    for (const [id, w] of widgets) ws.set(id, createWidgetMap({ ...w, text: id } as Omit<WidgetData, "id">));
    ws.set("c", createWidgetMap({ ...line({ route: "elbow", dash: "dotted", startCap: "diamond", endCap: "arrow", label: "流れ" }) } as Omit<WidgetData, "id">));
    const { html } = renderStaticSite(doc, { title: "t", imagePath: () => null });
    const g = connectorGeometry(line({ route: "elbow" }), widgets);
    expect(html).toContain(`d="${g.d}"`);
    expect(html).toContain('marker-start="url(#cap-diamond-334155)"');
    expect(html).toContain('<marker id="cap-arrow-334155"');
    expect(html).toContain(">流れ</text>");
  });
});
