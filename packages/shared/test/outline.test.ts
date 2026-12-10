import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { boardOutline, createWidgetMap, getWidgetsMap, type WidgetData } from "../src/index.ts";

const w = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  v: 1, createdBy: "u", createdAt: 1, updatedBy: "u", updatedAt: 1, ...over,
});

describe("boardOutline", () => {
  it("groups text by frame in reading order and finds a preview image", () => {
    const d = new Y.Doc();
    const ws = getWidgetsMap(d);
    ws.set("f2", createWidgetMap(w({ type: "frame", x: 0, y: 1000, w: 800, h: 500, props: { title: "第2章", showInToc: true } })));
    ws.set("f1", createWidgetMap(w({ type: "frame", x: 0, y: 0, w: 800, h: 500, props: { title: "第1章", showInToc: true } })));
    ws.set("a", createWidgetMap(w({ x: 300, y: 50, text: "右" })));
    ws.set("b", createWidgetMap(w({ x: 20, y: 50, text: "左" })));
    ws.set("r", createWidgetMap(w({ type: "text", x: 20, y: 1100, rich: "本文", text: undefined })));
    ws.set("img", createWidgetMap(w({ type: "image", x: 2000, y: 0, props: { src: `/assets/${"a".repeat(64)}`, alt: "写真" } })));
    ws.set("btn", createWidgetMap(w({ type: "button", x: 400, y: 1200, props: { label: "次へ", action: { kind: "jumpToPoint", x: 0, y: 0 } } })));
    const o = boardOutline(d);
    expect(o.sections.map((s) => s.title)).toEqual(["第1章", "第2章", ""]);
    expect(o.sections[0]!.texts).toEqual(["左", "右"]);
    expect(o.sections[1]!.texts).toEqual(["本文", "次へ"]);
    expect(o.sections[2]!.texts).toEqual(["写真"]);
    expect(o.image).toBe(`/assets/${"a".repeat(64)}`);
  });
});
