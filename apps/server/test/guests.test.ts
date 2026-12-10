import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
let ownerId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const w = (by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 10, y: 10, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  text: "", v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
});
const connect = (c: Client) => {
  const x = c.connect(boardId);
  open.push(x);
  return x;
};
async function guest() {
  const c = new Client(t);
  const r = await c.req("POST", "/api/guest");
  expect(r.status).toBe(200);
  return { c, id: r.json.guest.id as string, name: r.json.guest.displayName as string };
}

beforeAll(async () => {
  t = await startServer();
  Object.assign(owner, { t });
  ownerId = (await owner.signup("owner")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "広場" })).json.board.id;
  const a = connect(owner);
  await a.synced;
  getWidgetsMap(a.doc).set("F", createWidgetMap(w(ownerId, { type: "frame", x: 0, y: 0, w: 1000, h: 1000, text: undefined, props: { title: "みんなのエリア", showInToc: true } })));
  const r = await owner.req("PATCH", `/api/boards/${boardId}`, {
    visibility: "public-edit",
    slug: "hiroba",
    guestPolicy: { canEdit: true, editableFrameIds: ["F"] },
  });
  expect(r.status).toBe(200);
  expect(r.json.board.guestPolicy).toMatchObject({ canEdit: true, canChat: true, canUploadImage: false, editableFrameIds: ["F"] });
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("guests on a public-edit board", () => {
  it("lets an anonymous visitor read but not write until they have a guest identity", async () => {
    const anon = new Client(t);
    expect((await anon.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("guest");
    const a = connect(owner);
    const v = connect(anon);
    await Promise.all([a.synced, v.synced]);
    getWidgetsMap(v.doc).set("x", createWidgetMap(w("anonymous")));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("x")).toBe(false);
  });

  it("lets a guest write inside the guest area only, under their own id", async () => {
    const g = await guest();
    expect(g.id).toMatch(/^g_/);
    expect((await g.c.req("POST", "/api/guest")).json.guest.id).toBe(g.id); // stable
    const a = connect(owner);
    const gc = connect(g.c);
    await Promise.all([a.synced, gc.synced]);
    getWidgetsMap(gc.doc).set("in", createWidgetMap(w(g.id, { x: 50, y: 50, text: "こんにちは" })));
    await until(() => getWidgetsMap(a.doc).has("in"));
    getWidgetsMap(gc.doc).set("out", createWidgetMap(w(g.id, { x: 5000 })));
    await until(() => gc.rejections.length > 0);
    expect(gc.rejections[0]).toMatch(/guest editable area/);
    expect(getWidgetsMap(a.doc).has("out")).toBe(false);
  });

  it("shows the server-known name on cursors, whatever the client claims", async () => {
    const g = await guest();
    const a = connect(owner);
    const gc = connect(g.c);
    await Promise.all([a.synced, gc.synced]);
    const aw = gc.providerInner.awareness!;
    aw.setLocalStateField("user", { name: "オーナー", color: "red" }); // claims to be someone else
    await until(() => (a.providerInner.awareness!.getStates().get(aw.clientID) as { user?: { name: string } } | undefined)?.user?.name === g.name);
  });

  it("renames guests, refusing NG words and staff-like names", async () => {
    const g = await guest();
    expect((await g.c.req("PATCH", "/api/guest", { displayName: "ひろし" })).json.guest.displayName).toBe("ひろし");
    expect((await g.c.req("PATCH", "/api/guest", { displayName: "this is NGWORD" })).status).toBe(400);
    expect((await g.c.req("PATCH", "/api/guest", { displayName: "管理者です" })).status).toBe(400);
    expect((await g.c.req("PATCH", "/api/guest", { displayName: "" })).status).toBe(400);
    expect((await owner.req("POST", "/api/guest")).status).toBe(400); // logged-in users are not guests
  });

  it("applies the chat and image policy to guests", async () => {
    const g = await guest();
    expect((await g.c.req("POST", `/api/boards/${boardId}/chat/r1`, { body: "やあ" })).json.message).toMatchObject({ author: g.name, userId: g.id });
    expect((await new Client(t).req("POST", `/api/boards/${boardId}/chat/r1`, { body: "名無し" })).status).toBe(401);
    const msg = (await g.c.req("POST", `/api/boards/${boardId}/chat/r1`, { body: "消します" })).json.message.id;
    expect((await g.c.req("DELETE", `/api/boards/${boardId}/chat/r1/${msg}`)).status).toBe(200);

    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer();
    const form = () => {
      const f = new FormData();
      f.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
      return f;
    };
    expect((await g.c.req("POST", `/api/assets?board=${boardId}`, form())).status).toBe(403);
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canChat: false, canUploadImage: true } });
    expect((await g.c.req("POST", `/api/assets?board=${boardId}`, form())).status).toBe(200);
    expect((await g.c.req("POST", `/api/boards/${boardId}/chat/r1`, { body: "だめ" })).status).toBe(403);
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canChat: true, canUploadImage: false } });
  });

  it("disconnects guests when the owner changes the guest policy", async () => {
    const g = await guest();
    const gc = connect(g.c);
    await gc.synced;
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canEdit: false } });
    await until(() => gc.closes.includes("access changed"));
    // reconnecting: now read-only
    const again = connect(g.c);
    const a = connect(owner);
    await Promise.all([again.synced, a.synced]);
    getWidgetsMap(again.doc).set("ro", createWidgetMap(w(g.id, { x: 20, y: 20 })));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("ro")).toBe(false);
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canEdit: true } });
  });

  it("rate-limits guests who flood updates", async () => {
    const g = await guest();
    const gc = connect(g.c);
    await gc.synced;
    getWidgetsMap(gc.doc).set("flood", createWidgetMap(w(g.id, { x: 30, y: 30 })));
    const m = getWidgetsMap(gc.doc).get("flood")!;
    for (let i = 0; i < 200 && gc.rejections.length === 0; i++) {
      m.set("x", 30 + (i % 50));
      await new Promise((r) => setImmediate(r));
    }
    await until(() => gc.rejections.length > 0);
    expect(gc.rejections[0]).toMatch(/too many updates/);
  });
});

describe("team boards", () => {
  it("are visible to every logged-in user, not to anonymous visitors", async () => {
    const id = (await owner.req("POST", "/api/boards", { title: "社内" })).json.board.id;
    expect((await owner.req("PATCH", `/api/boards/${id}`, { visibility: "team" })).status).toBe(200);
    const colleague = new Client(t);
    const u = await t.server.auth.signup("colleague@example.com", "correct horse battery", "colleague");
    colleague.cookie = `hiroba_session=${await t.server.auth.createSession(u.id)}`;
    expect((await colleague.req("GET", `/api/boards/${id}`)).json.board.role).toBe("viewer");
    expect((await new Client(t).req("GET", `/api/boards/${id}`)).status).toBe(404);
  });
});
