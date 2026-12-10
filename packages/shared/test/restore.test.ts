import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createWidgetMap, docFromState, getMetaMap, getWidgetsMap, restoreInto, type WidgetData } from "../src/index.ts";

const w = (over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  text: "hello", v: 1, createdBy: "u", createdAt: 1, updatedBy: "u", updatedAt: 1, ...over,
});

describe("restoreInto", () => {
  it("brings back deleted, changed and rich-text widgets and removes new ones", () => {
    const doc = new Y.Doc();
    const ws = getWidgetsMap(doc);
    ws.set("keep", createWidgetMap(w()));
    ws.set("edit", createWidgetMap(w({ x: 10 })));
    ws.set("gone", createWidgetMap(w({ text: "deleted later" })));
    ws.set("rich", createWidgetMap(w({ type: "text", text: undefined, rich: "rich body" })));
    getMetaMap(doc).set("initialView", { x: 1, y: 2, zoom: 1 });
    const snapshot = Y.encodeStateAsUpdate(doc);

    // later edits
    ws.get("edit")!.set("x", 999);
    ws.delete("gone");
    ws.set("new", createWidgetMap(w()));
    const frag = ws.get("rich")!.get("rich") as Y.XmlFragment;
    ((frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, "CHANGED ");
    getMetaMap(doc).set("initialView", { x: 5, y: 5, zoom: 2 });

    let updates = 0;
    doc.on("update", () => updates++);
    const stats = restoreInto(doc, docFromState(snapshot));
    expect(updates).toBe(1); // one transaction
    expect(stats).toEqual({ removed: 1, replaced: 2, added: 1 });
    expect(ws.get("edit")!.get("x")).toBe(10);
    expect((ws.get("gone")!.get("text") as Y.Text).toString()).toBe("deleted later");
    expect(ws.has("new")).toBe(false);
    expect((ws.get("rich")!.get("rich") as Y.XmlFragment).toString()).toBe("<paragraph>rich body</paragraph>");
    expect(getMetaMap(doc).get("initialView")).toEqual({ x: 1, y: 2, zoom: 1 });
  });

  it("is a forward change: a collaborator that never saw the snapshot converges", () => {
    const a = new Y.Doc();
    getWidgetsMap(a).set("w", createWidgetMap(w({ x: 1 })));
    const snap = Y.encodeStateAsUpdate(a);
    getWidgetsMap(a).get("w")!.set("x", 2);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); // b only knows x=2
    restoreInto(a, docFromState(snap));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    expect(getWidgetsMap(b).get("w")!.get("x")).toBe(1);
  });
});
