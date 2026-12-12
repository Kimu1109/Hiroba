/** Arrows stay where they are drawn: index, stored box and geometry agree. */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BoardStore } from "../src/store.ts";
import { connectorPoints } from "../src/connector-geometry.ts";

const store = () => new BoardStore(new Y.Doc(), "u1");
const sticky = (s: BoardStore, x: number, y: number) => s.create({ type: "sticky", x, y, w: 100, h: 100 });

describe("connectors", () => {
  it("are indexed where they are drawn, also after the widgets they join move", () => {
    const s = store();
    const a = sticky(s, 0, 0);
    const b = sticky(s, 400, 0);
    const c = s.create({ type: "connector", x: 0, y: 0, w: 1, h: 1, props: { from: { id: a, x: 50, y: 50 }, to: { id: b, x: 450, y: 50 }, arrow: "end", color: "#000", width: 2 } });
    const hits = (x: number, y: number) => s.query({ x, y, w: 1, h: 1 }).map((w) => w.id);
    expect(hits(250, 50)).toContain(c); // midway between the stickies, though its stored box said 0,0 1x1
    s.update(b, { x: 400, y: 600 });
    const [p, q] = connectorPoints(s.widgets.get(c)!, s.widgets);
    expect(p.y).toBeGreaterThan(50);
    expect(q).toEqual({ x: 450 - 50 * (400 - 50 + 50) / (600), y: 600 }); // enters b through its top edge
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    expect(hits(mid.x, mid.y)).toContain(c);
    expect(hits(250, 50)).not.toContain(c);
    // the stored box (read by the server, exports, older clients) followed too
    const w = s.widgets.get(c)!;
    expect([w.x, w.y, w.x + w.w, w.y + w.h]).toEqual([Math.round(Math.min(p.x, q.x)), Math.round(Math.min(p.y, q.y)), Math.round(Math.min(p.x, q.x)) + Math.round(Math.abs(p.x - q.x)), Math.round(Math.min(p.y, q.y)) + Math.round(Math.abs(p.y - q.y))]);
  });

  it("follow widgets moved by someone else, and forget a widget that is deleted", () => {
    const doc = new Y.Doc();
    const s = new BoardStore(doc, "u1");
    const a = sticky(s, 0, 0);
    const b = sticky(s, 400, 0);
    const c = s.create({ type: "connector", x: 0, y: 0, w: 1, h: 1, props: { from: { id: a, x: 50, y: 50 }, to: { id: b, x: 450, y: 50 }, arrow: "end", color: "#000", width: 2 } });
    // another client moves b (a remote update, not through this store)
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getMap<Y.Map<unknown>>("widgets").get(b)!.set("y", 800);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    const [, q] = connectorPoints(s.widgets.get(c)!, s.widgets);
    expect(q.y).toBe(800);
    expect(s.query({ x: q.x - 1, y: q.y - 1, w: 2, h: 2 }).map((w) => w.id)).toContain(c);
    s.remove([b]);
    expect(s.widgets.has(c)).toBe(false); // an arrow goes with the widget it points to
  });
});
