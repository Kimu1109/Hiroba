import { describe, expect, it, beforeEach } from "vitest";
import * as Y from "yjs";
import {
  BoardGuard,
  createWidgetMap,
  getMetaMap,
  getWidgetsMap,
  DEFAULT_GUEST_POLICY,
  type Actor,
  type WidgetData,
} from "../src/index.ts";

const owner: Actor = { role: "owner", userId: "owner" };
const editor: Actor = { role: "editor", userId: "ed" };
const guest: Actor = { role: "guest", userId: "g1" };
const viewer: Actor = { role: "viewer", userId: "v" };

function widget(by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> {
  return {
    type: "sticky", x: 10, y: 10, w: 100, h: 100, rotation: 0, z: "a0", locked: false,
    style: { fill: "#fde68a" }, props: {}, text: "hi", v: 1,
    createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
  };
}

let real: Y.Doc;
let guard: BoardGuard;

/** Make an edit on a client replica and push it through the guard. */
function edit(actor: Actor, fn: (doc: Y.Doc) => void, client?: Y.Doc) {
  const c = client ?? BoardGuard.clone(real);
  const sv = Y.encodeStateVector(real);
  fn(c);
  const update = Y.encodeStateAsUpdate(c, sv);
  const r = guard.check(update, actor);
  if (process.env.DEBUG_GUARD && !r.ok) console.log("REJECT", actor.role, r.reason);
  if (r.ok) Y.applyUpdate(real, update);
  return { ...r, client: c };
}

const sameState = () =>
  expect(Buffer.from(Y.encodeStateVector(guard.shadow))).toEqual(Buffer.from(Y.encodeStateVector(real)));

beforeEach(() => {
  real = new Y.Doc();
  real.transact(() => {
    const meta = getMetaMap(real);
    meta.set("visibility", "public-edit");
    meta.set("guestPolicy", { ...DEFAULT_GUEST_POLICY, canEdit: true, editableFrameIds: ["frame1"] });
    const ws = getWidgetsMap(real);
    ws.set("frame1", createWidgetMap(widget("owner", { type: "frame", x: 0, y: 0, w: 1000, h: 1000, props: { title: "Guests", showInToc: true }, text: undefined })));
    ws.set("locked1", createWidgetMap(widget("owner", { locked: true, x: 2000 })));
    ws.set("own1", createWidgetMap(widget("owner", { x: 3000 })));
  });
  guard = new BoardGuard(real);
});

describe("BoardGuard", () => {
  it("accepts an editor creating a widget", () => {
    const r = edit(editor, (d) => getWidgetsMap(d).set("n1", createWidgetMap(widget("ed"))));
    expect(r.ok).toBe(true);
    expect(getWidgetsMap(real).has("n1")).toBe(true);
    sameState();
  });

  it("rejects moving a locked widget and rolls the shadow back", () => {
    const r = edit(editor, (d) => {
      const m = getWidgetsMap(d).get("locked1")!;
      m.set("x", 5); m.set("updatedBy", "ed");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/locked/);
    expect(getWidgetsMap(real).get("locked1")!.get("x")).toBe(2000);
    sameState();
  });

  it("lets the owner edit and unlock a locked widget, but not an editor", () => {
    expect(edit(editor, (d) => { const m = getWidgetsMap(d).get("locked1")!; m.set("locked", false); m.set("updatedBy", "ed"); }).ok).toBe(false);
    expect(edit(owner, (d) => getWidgetsMap(d).get("locked1")!.set("x", 7)).ok).toBe(true);
    expect(edit(owner, (d) => getWidgetsMap(d).get("locked1")!.set("locked", false)).ok).toBe(true);
    sameState();
  });

  it("rejects typing into a locked widget's text", () => {
    const r = edit(editor, (d) => {
      const m = getWidgetsMap(d).get("locked1")!;
      (m.get("text") as Y.Text).insert(0, "x");
      m.set("updatedBy", "ed");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/locked/);
  });

  it("accepts text edits on an unlocked widget", () => {
    const r = edit(editor, (d) => {
      const m = getWidgetsMap(d).get("own1")!;
      (m.get("text") as Y.Text).insert(2, "!!");
      m.set("updatedBy", "ed");
    });
    expect(r.ok).toBe(true);
    expect((getWidgetsMap(real).get("own1")!.get("text") as Y.Text).toString()).toBe("hi!!");
  });

  it("restricts guests to the editable frame", () => {
    expect(edit(guest, (d) => getWidgetsMap(d).set("g-in", createWidgetMap(widget("g1", { x: 100, y: 100 })))).ok).toBe(true);
    const out = edit(guest, (d) => getWidgetsMap(d).set("g-out", createWidgetMap(widget("g1", { x: 5000 }))));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toMatch(/guest editable area/);
    // moving own widget out of the area is rejected too
    expect(edit(guest, (d) => getWidgetsMap(d).get("g-in")!.set("x", 990)).ok).toBe(false);
    sameState();
  });

  it("stops guests editing others' widgets and adding images", () => {
    expect(edit(guest, (d) => { const m = getWidgetsMap(d).get("own1")!; m.set("updatedBy", "g1"); }).ok).toBe(false);
    expect(edit(guest, (d) => getWidgetsMap(d).delete("own1")).ok).toBe(false);
    const img = edit(guest, (d) =>
      getWidgetsMap(d).set("img", createWidgetMap(widget("g1", { type: "image", props: { src: "https://e.x/a.png", alt: "" }, text: undefined }))),
    );
    expect(img.ok).toBe(false);
  });

  it("rejects guests when the board is not public-edit", () => {
    getMetaMap(real).set("visibility", "public-view");
    guard.resync();
    expect(edit(guest, (d) => getWidgetsMap(d).set("g2", createWidgetMap(widget("g1", { x: 100 })))).ok).toBe(false);
  });

  it("only lets the owner change board settings", () => {
    expect(edit(editor, (d) => getMetaMap(d).set("title", "x")).ok).toBe(false);
    expect(edit(owner, (d) => getMetaMap(d).set("title", "x")).ok).toBe(true);
  });

  it("rejects unknown root types, viewers, spoofed authors and bad schema", () => {
    expect(edit(editor, (d) => d.getMap("evil").set("a", 1)).ok).toBe(false);
    expect(edit(viewer, (d) => getWidgetsMap(d).set("v1", createWidgetMap(widget("v")))).ok).toBe(false);
    expect(edit(editor, (d) => getWidgetsMap(d).set("s1", createWidgetMap(widget("owner", { updatedBy: "ed" })))).ok).toBe(false);
    expect(edit(editor, (d) => getWidgetsMap(d).set("s2", createWidgetMap(widget("ed", { x: Number.NaN })))).ok).toBe(false);
    const js = edit(editor, (d) =>
      getWidgetsMap(d).set("s3", createWidgetMap(widget("ed", { type: "button", text: undefined, props: { label: "x", action: { kind: "openUrl", url: "javascript:alert(1)" } } }))),
    );
    expect(js.ok).toBe(false);
    sameState();
  });

  it("rejects follow-up updates that depend on a rejected one", () => {
    const first = edit(guest, (d) => getWidgetsMap(d).set("bad", createWidgetMap(widget("g1", { x: 5000 }))));
    expect(first.ok).toBe(false);
    // same replica keeps editing the rejected widget: its update references unknown structs
    const c = first.client;
    const sv = Y.encodeStateVector(c);
    getWidgetsMap(c).get("bad")!.set("x", 100);
    const r = guard.check(Y.encodeStateAsUpdate(c, sv), guest);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/missing dependencies/);
    sameState();
  });

  it("keeps accepting valid updates from others after a rejection", () => {
    edit(guest, (d) => getWidgetsMap(d).set("bad", createWidgetMap(widget("g1", { x: 5000 }))));
    expect(edit(editor, (d) => getWidgetsMap(d).set("ok", createWidgetMap(widget("ed")))).ok).toBe(true);
    expect(getWidgetsMap(real).has("bad")).toBe(false);
    expect(getWidgetsMap(real).has("ok")).toBe(true);
    sameState();
  });

  it("accepts rich-text edits by another editor without touching updatedBy", () => {
    expect(edit(owner, (d) => getWidgetsMap(d).set("r1", createWidgetMap(widget("owner", { type: "text", text: undefined, rich: "hello" })))).ok).toBe(true);
    const r = edit(editor, (d) => {
      const frag = getWidgetsMap(d).get("r1")!.get("rich") as Y.XmlFragment;
      const p = frag.get(0) as Y.XmlElement;
      (p.get(0) as Y.XmlText).insert(5, " world", { bold: {} });
    });
    expect(r.ok).toBe(true);
    expect(getWidgetsMap(real).get("r1")!.get("updatedBy")).toBe("owner");
    expect((getWidgetsMap(real).get("r1")!.get("rich") as Y.XmlFragment).toString()).toContain("world");
  });

  it("still rejects setting updatedBy to someone else, and rich edits on locked widgets", () => {
    edit(owner, (d) => getWidgetsMap(d).set("r2", createWidgetMap(widget("owner", { type: "text", text: undefined, rich: "x", locked: true }))));
    expect(edit(editor, (d) => getWidgetsMap(d).get("own1")!.set("updatedBy", "owner2")).ok).toBe(false);
    const r = edit(editor, (d) => {
      const frag = getWidgetsMap(d).get("r2")!.get("rich") as Y.XmlFragment;
      frag.insert(1, [new Y.XmlElement("paragraph")]);
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/locked/);
  });

  it("requires rich to be a Y.XmlFragment", () => {
    const r = edit(editor, (d) => {
      const m = createWidgetMap(widget("ed", { type: "text", text: undefined }));
      m.set("rich", new Y.Text("not xml"));
      getWidgetsMap(d).set("bad-rich", m);
    });
    expect(r.ok).toBe(false);
    sameState();
  });
});
