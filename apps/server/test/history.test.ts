import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
let ownerId = "";
let editorId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const w = (by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  text: "v1", v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
});

beforeAll(async () => {
  t = await startServer();
  Object.assign(owner, { t });
  Object.assign(editor, { t });
  ownerId = (await owner.signup("owner")).id;
  editorId = (await editor.signup("editor")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "history" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "editor" });
  await editor.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("history", () => {
  it("saves a labelled snapshot and restores it live to connected clients", async () => {
    const a = owner.connect(boardId);
    const b = editor.connect(boardId);
    open.push(a, b);
    await Promise.all([a.synced, b.synced]);
    getWidgetsMap(a.doc).set("w1", createWidgetMap(w(ownerId, { x: 1 })));
    await until(() => getWidgetsMap(b.doc).has("w1"));

    const snap = await editor.req("POST", `/api/boards/${boardId}/snapshots`, { label: "初版" });
    expect(snap.status).toBe(200);

    // later: the editor moves w1 and adds w2
    const m = getWidgetsMap(b.doc).get("w1")!;
    b.doc.transact(() => {
      m.set("x", 500);
      m.set("updatedBy", editorId);
    });
    getWidgetsMap(b.doc).set("w2", createWidgetMap(w(editorId)));
    await until(() => getWidgetsMap(a.doc).has("w2"));

    // only the owner may restore
    expect((await editor.req("POST", `/api/boards/${boardId}/snapshots/${snap.json.snapshot.id}/restore`)).status).toBe(403);
    const r = await owner.req("POST", `/api/boards/${boardId}/snapshots/${snap.json.snapshot.id}/restore`);
    expect(r.status).toBe(200);
    expect(r.json.restored).toMatchObject({ removed: 1, replaced: 1, added: 0 });

    // both clients follow, without reconnecting
    await until(() => !getWidgetsMap(b.doc).has("w2") && getWidgetsMap(b.doc).get("w1")!.get("x") === 1);
    await until(() => !getWidgetsMap(a.doc).has("w2"));

    // and the editor can keep editing right away (the guard's shadow followed the restore)
    getWidgetsMap(b.doc).set("after", createWidgetMap(w(editorId)));
    await until(() => getWidgetsMap(a.doc).has("after"));
    expect(b.rejections).toEqual([]);

    // the state before the restore was kept, so the restore can be undone
    const list = await owner.req("GET", `/api/boards/${boardId}/snapshots`);
    const labelled = list.json.snapshots.filter((s: { label: string | null }) => s.label !== null);
    expect(labelled.map((s: { label: string }) => s.label)).toEqual(["復元前の状態", "初版"]);
    expect(labelled[0].widgetCount).toBe(2);
  });

  it("restores a board nobody has open (stored state)", async () => {
    open.forEach((o) => o.provider.destroy());
    open.length = 0;
    await new Promise((r) => setTimeout(r, 300)); // let the board unload
    const list = await owner.req("GET", `/api/boards/${boardId}/snapshots`);
    const first = list.json.snapshots.find((s: { label: string }) => s.label === "初版");
    expect((await owner.req("POST", `/api/boards/${boardId}/snapshots/${first.id}/restore`)).status).toBe(200);
    const c = owner.connect(boardId);
    open.push(c);
    await c.synced;
    expect(getWidgetsMap(c.doc).has("after")).toBe(false);
    expect(getWidgetsMap(c.doc).get("w1")!.get("x")).toBe(1);
  });

  it("hides history from viewers and other boards", async () => {
    const other = new Client(t);
    await other.signup("other");
    expect((await other.req("GET", `/api/boards/${boardId}/snapshots`)).status).toBe(404);
    const ob = (await other.req("POST", "/api/boards", { title: "x" })).json.board.id;
    const list = await owner.req("GET", `/api/boards/${boardId}/snapshots`);
    expect((await other.req("POST", `/api/boards/${ob}/snapshots/${list.json.snapshots[0].id}/restore`)).status).toBe(404);
  });

  it("takes an automatic snapshot when an edited board is saved", async () => {
    const id = (await owner.req("POST", "/api/boards", { title: "auto" })).json.board.id;
    const c = owner.connect(id);
    open.push(c);
    await c.synced;
    getWidgetsMap(c.doc).set("a", createWidgetMap(w(ownerId)));
    // the board is saved ~2 s after the last edit; the first save also snapshots it
    const t0 = Date.now();
    let auto: { label: string | null }[] = [];
    while (Date.now() - t0 < 8000) {
      auto = (await owner.req("GET", `/api/boards/${id}/snapshots`)).json.snapshots;
      if (auto.length) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatchObject({ label: null, widgetCount: 1, author: null });
  });
});
