import { describe, expect, it, beforeEach } from "vitest";
import * as Y from "yjs";
import {
  applyTemplate,
  BoardGuard,
  boardOutline,
  checkWidgetSchema,
  cloneWidgetMap,
  createWidgetMap,
  formatDuration,
  getWidgetsMap,
  renderStaticSite,
  sortedTodoItems,
  widgetToJSON,
  type Actor,
  type WidgetData,
} from "../src/index.ts";

const editor: Actor = { role: "editor", userId: "ed" };
const other: Actor = { role: "editor", userId: "ed2" };

const base = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "todo", x: 0, y: 0, w: 300, h: 300, rotation: 0, z: "a0", locked: false,
  style: {}, props: { title: "やること" }, v: 1,
  createdBy: "ed", createdAt: 1, updatedBy: "ed", updatedAt: 1, ...over,
});

let real: Y.Doc;
let guard: BoardGuard;

function edit(actor: Actor, fn: (doc: Y.Doc) => void, client?: Y.Doc) {
  const c = client ?? BoardGuard.clone(real);
  const sv = Y.encodeStateVector(real);
  fn(c);
  const update = Y.encodeStateAsUpdate(c, sv);
  const r = guard.check(update, actor);
  if (r.ok) Y.applyUpdate(real, update);
  return r;
}

beforeEach(() => {
  real = new Y.Doc();
  getWidgetsMap(real);
  guard = new BoardGuard(real);
});

describe("checklist items (D63)", () => {
  it("are a Y.Map that merges item by item", () => {
    expect(edit(editor, (d) => getWidgetsMap(d).set("t", createWidgetMap(base({ items: { a: { text: "A", done: false, order: "a0" }, b: { text: "B", done: false, order: "a1" } } }))))).toMatchObject({ ok: true });
    // two people check different items at the same time: both stay checked
    const c1 = BoardGuard.clone(real);
    const c2 = BoardGuard.clone(real);
    const check = (d: Y.Doc, iid: string, by: string) => {
      const m = getWidgetsMap(d).get("t")!;
      const items = m.get("items") as Y.Map<unknown>;
      d.transact(() => {
        items.set(iid, { ...(items.get(iid) as object), done: true, doneBy: by });
        m.set("updatedBy", by);
      });
    };
    expect(edit(editor, (d) => check(d, "a", "ed"), c1).ok).toBe(true);
    expect(edit(other, (d) => check(d, "b", "ed2"), c2).ok).toBe(true);
    const w = widgetToJSON("t", getWidgetsMap(real).get("t")!);
    expect(w.items?.a?.done).toBe(true);
    expect(w.items?.b?.done).toBe(true);
    expect(sortedTodoItems(w.items).map((i) => i.text)).toEqual(["A", "B"]);
  });

  it("are checked like the rest of the widget", () => {
    expect(checkWidgetSchema({ id: "x", ...base({ items: { a: { text: "x".repeat(501), done: false, order: "a0" } } }) })).toMatch(/items/);
    expect(checkWidgetSchema({ id: "x", ...base({ items: { a: { text: "ok", done: false, order: "a0", due: "tomorrow" } } }) })).toMatch(/due/);
    expect(checkWidgetSchema({ id: "x", ...base({ type: "sticky", props: {}, items: {} }) })).toMatch(/items only/);
    const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`i${i}`, { text: "", done: false, order: `a${i}` }]));
    expect(checkWidgetSchema({ id: "x", ...base({ items: many }) })).toMatch(/200/);
    // a nested shared type in place of a plain item is refused
    const r = edit(editor, (d) => {
      const m = createWidgetMap(base({ items: {} }));
      getWidgetsMap(d).set("t", m);
      (m.get("items") as Y.Map<unknown>).set("a", new Y.Map());
    });
    expect(r).toMatchObject({ ok: false });
  });

  it("are copied by snapshots, imports and templates", () => {
    const m = createWidgetMap(base({ items: { a: { text: "A", done: true, order: "a0" } } }));
    const d = new Y.Doc();
    getWidgetsMap(d).set("t", m);
    const copy = cloneWidgetMap(m);
    const d2 = new Y.Doc();
    getWidgetsMap(d2).set("t", copy);
    expect(copy.get("items")).toBeInstanceOf(Y.Map);
    expect(widgetToJSON("t", copy).items).toEqual({ a: { text: "A", done: true, order: "a0" } });
    expect(boardOutline(d).sections.flatMap((s) => s.texts).join()).toContain("A");
  });
});

describe("polls (D64)", () => {
  const poll = (props: Record<string, unknown>) => ({
    id: "p", ...base({ type: "vote", props: { question: "どれ?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], maxChoices: 1, anonymous: false, showResults: "always", closed: false, ...props } }),
  });
  it("need two to twenty distinct options and a sensible number of choices", () => {
    expect(checkWidgetSchema(poll({}))).toBeNull();
    expect(checkWidgetSchema(poll({ options: [{ id: "a", label: "A" }] }))).toMatch(/options/);
    expect(checkWidgetSchema(poll({ options: [{ id: "a", label: "A" }, { id: "a", label: "B" }] }))).toMatch(/重複/);
    expect(checkWidgetSchema(poll({ maxChoices: 3 }))).toMatch(/選べる数/);
  });
});

describe("timers (D65)", () => {
  const timer = (props: Record<string, unknown>) => base({ type: "timer", props: { mode: "countdown", durationMs: 300_000, state: "idle", elapsedMs: 0, ...props } });
  it("start at the server's time, not a device's", () => {
    expect(edit(editor, (d) => getWidgetsMap(d).set("t", createWidgetMap(timer({}))))).toMatchObject({ ok: true });
    const start = (at: number) => (d: Y.Doc) => getWidgetsMap(d).get("t")!.set("props", { mode: "countdown", durationMs: 300_000, state: "running", elapsedMs: 0, startedAt: at });
    expect(edit(editor, start(Date.now() - 60_000))).toMatchObject({ ok: false });
    expect(edit(editor, start(Date.now() + 1000))).toMatchObject({ ok: true });
    // pausing keeps the old start untouched: fine however long ago it was
    expect(edit(editor, (d) => getWidgetsMap(d).get("t")!.set("props", { ...(getWidgetsMap(d).get("t")!.get("props") as object), state: "paused", elapsedMs: 5000 }))).toMatchObject({ ok: true });
  });
  it("formats durations", () => {
    expect(formatDuration(65_000)).toBe("01:05");
    expect(formatDuration(3_725_000)).toBe("1:02:05");
  });
});

describe("templates and the static export (M9)", () => {
  it("KPT has a timer and a checklist; the export shows them", () => {
    const d = new Y.Doc();
    expect(applyTemplate(d, "retro", "me")).toBe(true);
    const types = [...getWidgetsMap(d).values()].map((m) => m.get("type"));
    expect(types).toContain("timer");
    expect(types).toContain("todo");
    for (const [id, m] of getWidgetsMap(d)) expect(checkWidgetSchema(widgetToJSON(id, m))).toBeNull();
    const { html } = renderStaticSite(d, { title: "t", imagePath: () => null });
    expect(html).toContain("05:00");
    expect(html).toContain("決まったこと");
  });
  it("shows poll results only when given", () => {
    const d = new Y.Doc();
    getWidgetsMap(d).set("p", createWidgetMap(base({ type: "vote", props: { question: "<b>どれ</b>", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], maxChoices: 1, anonymous: true, showResults: "always", closed: false } })));
    expect(renderStaticSite(d, { title: "t", imagePath: () => null }).html).not.toContain(" 票");
    const html = renderStaticSite(d, { title: "t", imagePath: () => null, polls: new Map([["p", { a: 3, b: 1 }]]) }).html;
    expect(html).toContain("3 票");
    expect(html).toContain("&lt;b&gt;");
  });
});
