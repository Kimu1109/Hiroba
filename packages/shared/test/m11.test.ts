import { describe, expect, it } from "vitest";
import { layoutReplies, planReplyDelete, REPLY_LAYOUT, replyChangeAllowed, replyHeight, withoutReplies, type WidgetData } from "../src/index.ts";

let t = 0;
const widget = (id: string, over: Partial<WidgetData> = {}): WidgetData => ({
  id, type: "sticky", x: 0, y: 0, w: 200, h: 200, rotation: 0, z: "a0", locked: false,
  style: {}, props: {}, v: 1, createdBy: "u", createdAt: ++t, updatedBy: "u", updatedAt: t, ...over,
});
const reply = (id: string, to: string | undefined, root: string, over: Partial<WidgetData> = {}): WidgetData =>
  widget(id, {
    type: "reply", w: 200, h: 56,
    props: { text: id, mentions: [], images: [], color: "yellow", author: { kind: "user", id: "u", name: "U" } },
    reply: { ...(to ? { to } : {}), root, attached: !!to },
    ...over,
  });
const lay = (ws: WidgetData[], fold: "auto" | "open" | "closed" = "auto") => {
  const m = new Map(ws.map((w) => [w.id, w]));
  return layoutReplies((id) => m.get(id), ws.filter((w) => w.type === "reply"), () => fold);
};

describe("reply columns (D74)", () => {
  it("stacks replies to the right of the widget, replies to replies one step in", () => {
    const s = widget("s", { x: 100, y: 50 });
    const a = reply("a", "s", "a");
    const b = reply("b", "a", "a");
    const c = reply("c", "s", "c");
    const l = lay([s, a, b, c]);
    const x0 = 100 + 200 + REPLY_LAYOUT.gap;
    expect(l.place.get("a")).toMatchObject({ x: x0, y: 50 });
    expect(l.place.get("b")).toMatchObject({ x: x0 + REPLY_LAYOUT.indent, y: 50 + replyHeight(a) + REPLY_LAYOUT.spacing });
    expect(l.place.get("c")!.y).toBeGreaterThan(l.place.get("b")!.y);
    expect(l.columns.get("s")).toMatchObject({ count: 3, hidden: 0 });
  });

  it("shows the newest 2 threads when more than 3 are open, and folds resolved threads", () => {
    const s = widget("s");
    const rs = ["a", "b", "c", "d"].map((id) => reply(id, "s", id));
    let l = lay([s, ...rs]);
    expect([...l.hidden].sort()).toEqual(["a", "b"]);
    expect(l.columns.get("s")!.hidden).toBe(2);
    l = lay([s, ...rs], "open");
    expect(l.hidden.size).toBe(0);
    const done = reply("e", "s", "e");
    done.reply!.resolvedAt = 1;
    l = lay([s, rs[0]!, done]);
    expect(l.hidden.has("e")).toBe(true);
    expect(l.columns.get("s")!.resolved).toBe(1);
  });

  it("hides replies whose widget is gone, and leaves free replies alone", () => {
    const a = reply("a", "gone", "a");
    const free = reply("f", "gone", "f", { reply: { to: "gone", root: "f", attached: false } });
    const l = lay([a, free]);
    expect(l.hidden.has("a")).toBe(true);
    expect(l.hidden.has("f")).toBe(false);
    expect(withoutReplies(new Map([[a.id, a], ["s", widget("s")]])).has("a")).toBe(false);
  });
});

describe("deleting a reply (D74)", () => {
  it("leaves a placeholder while it has replies, and tidies placeholders up", () => {
    const a = reply("a", "s", "a");
    const b = reply("b", "a", "a");
    const m = new Map([a, b].map((w) => [w.id, w]));
    expect(planReplyDelete(m, "a")).toEqual({ remove: [], tombstone: "a" });
    m.set("a", { ...a, props: { ...a.props, deleted: true } });
    expect(planReplyDelete(m, "b").remove.sort()).toEqual(["a", "b"]);
  });
});

describe("what a connection may change on a reply (D74)", () => {
  it("lets the colour and the column change, not the text or the thread", () => {
    const a = reply("a", "s", "a");
    expect(replyChangeAllowed(a, { ...a, props: { ...a.props, color: "blue" } })).toBeNull();
    expect(replyChangeAllowed(a, { ...a, reply: { ...a.reply!, attached: false }, x: 500 })).toBeNull();
    expect(replyChangeAllowed(a, { ...a, props: { ...a.props, text: "なりすまし" } })).toMatch(/server/);
    expect(replyChangeAllowed(a, { ...a, reply: { ...a.reply!, resolvedAt: 5 } })).toMatch(/server/);
  });
});
