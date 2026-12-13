import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { checkWidgetSchema, createWidgetMap, getWidgetsMap, widgetToJSON, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const alice = new Client(null as never);
const bob = new Client(null as never);
let aliceId = "";
const open: { provider: { destroy(): void } }[] = [];
const connect = (c: Client, id: string) => {
  const x = c.connect(id);
  open.push(x);
  return x;
};
const widgets = async (c: Client, id: string) => {
  const x = connect(c, id);
  await x.synced;
  const out: WidgetData[] = [];
  getWidgetsMap(x.doc).forEach((m, wid) => out.push(widgetToJSON(wid, m)));
  return { list: out, doc: x.doc, x };
};

beforeAll(async () => {
  t = await startServer();
  Object.assign(alice, { t });
  Object.assign(bob, { t });
  aliceId = (await alice.signup("alice")).id;
  await bob.signup("bob");
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("built-in templates", () => {
  it("are listed to logged-in people", async () => {
    expect((await new Client(t).req("GET", "/api/templates")).status).toBe(401);
    const r = await alice.req("GET", "/api/templates");
    expect(r.json.builtin.map((x: { id: string }) => x.id)).toEqual(["kanban", "retro", "minutes", "event"]);
  });

  it.each(["kanban", "retro", "minutes", "event"])("%s makes a board whose widgets pass the board's checks and can be edited", async (tpl) => {
    const r = await alice.req("POST", "/api/boards/from-template", { template: tpl });
    expect(r.status).toBe(200);
    expect(r.json.board).toMatchObject({ role: "owner", visibility: "private" });
    const { list, doc, x } = await widgets(alice, r.json.board.id);
    expect(list.length).toBeGreaterThan(2);
    for (const w of list) expect(checkWidgetSchema(w), `${w.type} ${w.id}`).toBeNull();
    // frames come in presentation order
    const frames = list.filter((w) => w.type === "frame").sort((a, b) => (a.props.presentationOrder as number) - (b.props.presentationOrder as number));
    expect(frames.map((f) => f.props.presentationOrder)).toEqual(frames.map((_, i) => i));
    // jump buttons point at widgets that exist
    for (const b of list.filter((w) => w.type === "button")) expect(list.some((w) => w.id === (b.props.action as { widgetId: string }).widgetId)).toBe(true);
    // the owner can keep editing (nothing in the template trips the server's guard)
    getWidgetsMap(doc).set("mine", createWidgetMap({ type: "sticky", x: 5000, y: 5000, w: 100, h: 100, rotation: 0, z: "zz", locked: false, style: {}, props: {}, text: "追加", v: 1, createdBy: aliceId, createdAt: 1, updatedBy: aliceId, updatedAt: 1 }));
    await until(() => x.providerInner.unsyncedChanges === 0);
    expect(x.rejections).toEqual([]);
  });

  it("refuses unknown templates", async () => {
    expect((await alice.req("POST", "/api/boards/from-template", { template: "nope" })).status).toBe(404);
  });
});

describe("duplicates and shared templates", () => {
  let src = "";
  let imageSrc = "";

  beforeAll(async () => {
    src = (await alice.req("POST", "/api/boards", { title: "元のボード" })).json.board.id;
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#00aa00" } }).png().toBuffer();
    const f = new FormData();
    f.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
    imageSrc = (await alice.req("POST", `/api/assets?board=${src}`, f)).json.asset.src;
    const x = connect(alice, src);
    await x.synced;
    const base = { rotation: 0, locked: false, style: {}, v: 1, createdBy: aliceId, createdAt: 1, updatedBy: aliceId, updatedAt: 1 };
    getWidgetsMap(x.doc).set("s", createWidgetMap({ ...base, type: "sticky", x: 0, y: 0, w: 100, h: 100, z: "a0", props: {}, text: "元" }));
    getWidgetsMap(x.doc).set("i", createWidgetMap({ ...base, type: "image", x: 200, y: 0, w: 20, h: 20, z: "a1", props: { src: imageSrc, alt: "" } }));
    getWidgetsMap(x.doc).set("c", createWidgetMap({ ...base, type: "chat", x: 0, y: 200, w: 300, h: 300, z: "a2", props: { title: "話" } }));
    await until(() => x.providerInner.unsyncedChanges === 0);
    await alice.req("POST", `/api/boards/${src}/chat/c`, { body: "元のボードの発言" });
  });

  it("duplicates the document and its images, not the chat", async () => {
    expect((await bob.req("POST", `/api/boards/${src}/duplicate`)).status).toBe(404); // not a member
    const r = await alice.req("POST", `/api/boards/${src}/duplicate`);
    expect(r.json.board).toMatchObject({ title: "元のボード のコピー", role: "owner" });
    const { list } = await widgets(alice, r.json.board.id);
    expect(list.map((w) => w.id).sort()).toEqual(["c", "i", "s"]);
    expect(list.find((w) => w.id === "s")!.text).toBe("元");
    expect((await alice.req("GET", `/api/boards/${r.json.board.id}/chat/c`)).json.messages).toEqual([]);
    // the copy's export still carries the image (it is linked to the new board)
    const zip = await fetch(`${t.http}/api/boards/${r.json.board.id}/export`, { headers: { cookie: alice.cookie } });
    expect(zip.status).toBe(200);
  });

  it("lets the owner offer a board as a template to everyone", async () => {
    expect((await bob.req("PUT", `/api/boards/${src}/template`, { shared: true })).status).toBe(404);
    expect((await alice.req("PUT", `/api/boards/${src}/template`, { shared: true, description: "うちのチームの型" })).status).toBe(200);
    expect((await alice.req("GET", `/api/boards/${src}/template`)).json).toEqual({ shared: true, description: "うちのチームの型", includeReplies: false });
    const list = (await bob.req("GET", "/api/templates")).json.shared;
    expect(list).toEqual([{ id: src, title: "元のボード", description: "うちのチームの型", ownerName: "alice" }]);
    // bob cannot open alice's private board, but can start from its layout
    expect((await bob.req("GET", `/api/boards/${src}`)).status).toBe(404);
    const r = await bob.req("POST", "/api/boards/from-template", { template: src, title: "ぼくの版" });
    expect(r.json.board).toMatchObject({ title: "ぼくの版", role: "owner" });
    expect((await widgets(bob, r.json.board.id)).list.length).toBe(3);

    await alice.req("PUT", `/api/boards/${src}/template`, { shared: false });
    expect((await bob.req("GET", "/api/templates")).json.shared).toEqual([]);
    expect((await bob.req("POST", "/api/boards/from-template", { template: src })).status).toBe(404);
  });
});
