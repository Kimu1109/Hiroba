import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { ALL_COLORS, autoFontSize, BoardGuard, checkStyleValue, cleanStyle, createWidgetMap, getWidgetsMap, PALETTE, renderStaticSite, textCss, type Actor, type WidgetData } from "../src/index.ts";

const editor: Actor = { role: "editor", userId: "ed" };
const sticky = (over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 160, h: 120, rotation: 0, z: "a0", locked: false, style: {}, props: {}, text: "hi", v: 1,
  createdBy: "ed", createdAt: 1, updatedBy: "ed", updatedAt: 1, ...over,
});

describe("the style table (D56)", () => {
  it("accepts palette colours, sizes, fonts and alignments, and nothing else", () => {
    expect(checkStyleValue("fill", "#fde68a")).toBeNull();
    expect(checkStyleValue("fill", "red;}</style>")).not.toBeNull();
    expect(checkStyleValue("fill", "rgba(0,0,0,.1)")).not.toBeNull();
    expect(checkStyleValue("fontSize", 24)).toBeNull();
    expect(checkStyleValue("fontSize", "auto")).toBeNull();
    expect(checkStyleValue("fontSize", 500)).not.toBeNull();
    expect(checkStyleValue("fontFamily", "serif")).toBeNull();
    expect(checkStyleValue("fontFamily", "Comic Sans")).not.toBeNull();
    expect(checkStyleValue("textAlign", "center")).toBeNull();
    expect(checkStyleValue("behaviour", "url(x)")).not.toBeNull();
    expect(cleanStyle({ fill: "#fff", stroke: "javascript:", fontSize: 12, extra: 1 })).toEqual({ fill: "#fff", fontSize: 12 });
  });

  it("has 8 hues plus white, grey and black, each light and strong", () => {
    expect(PALETTE).toHaveLength(8);
    expect(ALL_COLORS).toHaveLength(11);
    for (const c of ALL_COLORS) for (const v of [c.light, c.strong]) expect(checkStyleValue("fill", v)).toBeNull();
  });

  it("is enforced by the server for values someone writes, not for what an old board already has", () => {
    const real = new Y.Doc();
    getWidgetsMap(real).set("old", createWidgetMap(sticky({ style: { fill: "rgba(0,0,0,0.1)" } })));
    const guard = new BoardGuard(real);
    const edit = (fn: (d: Y.Doc) => void) => {
      const c = BoardGuard.clone(real);
      const sv = Y.encodeStateVector(real);
      fn(c);
      const u = Y.encodeStateAsUpdate(c, sv);
      const r = guard.check(u, editor);
      if (r.ok) Y.applyUpdate(real, u);
      return r;
    };
    // moving a widget with an old-style value still works
    expect(edit((d) => getWidgetsMap(d).get("old")!.set("x", 50)).ok).toBe(true);
    // writing a bad value does not
    expect(edit((d) => getWidgetsMap(d).get("old")!.set("style", { fill: "rgba(0,0,0,0.1)", textColor: "red" })).ok).toBe(false);
    expect(edit((d) => getWidgetsMap(d).set("n", createWidgetMap(sticky({ style: { fontFamily: "Papyrus" } })))).ok).toBe(false);
    expect(edit((d) => getWidgetsMap(d).set("n", createWidgetMap(sticky({ style: { fill: "#bfdbfe", fontSize: 36, fontFamily: "serif", fontWeight: "bold", textAlign: "right" } })))).ok).toBe(true);
  });

  it("turns into the same text CSS for the editor and the static site", () => {
    expect(textCss("sticky", { fontSize: 36, fontFamily: "serif", textColor: "#dc2626", fontWeight: "bold" })).toMatchObject({ fontSize: 36, color: "#dc2626", fontWeight: 700 });
    expect(textCss("sticky", { fill: "#334155" }).color).toBe("#ffffff"); // readable on a dark fill
    const doc = new Y.Doc();
    getWidgetsMap(doc).set("s", createWidgetMap(sticky({ text: "大きな字", style: { fontSize: 36, fontFamily: "serif", textColor: "#dc2626", verticalAlign: "bottom" } })));
    getWidgetsMap(doc).set("bad", createWidgetMap(sticky({ x: 300, text: "x", style: { textColor: "red;background:url(//evil)" } })));
    const { html } = renderStaticSite(doc, { title: "t", imagePath: () => null });
    expect(html).toMatch(/class="w sticky va-bottom"[^>]*font-size:36px[^>]*font-family:'Noto Serif JP'[^>]*color:#dc2626/);
    expect(html).not.toContain("evil");
  });

  it("estimates an automatic size that shrinks with longer text", () => {
    const short = autoFontSize("はい", 160, 120);
    const long = autoFontSize("これはとても長い文章で、付箋の中に収まるように文字が小さくなるはずです。".repeat(2), 160, 120);
    expect(short).toBeGreaterThan(long);
    expect(long).toBeGreaterThanOrEqual(10);
    expect(short).toBeLessThanOrEqual(48);
  });
});
