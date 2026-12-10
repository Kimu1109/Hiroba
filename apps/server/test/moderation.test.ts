import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const member = new Client(null as never);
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
  return { c, id: r.json.guest.id as string };
}

beforeAll(async () => {
  t = await startServer();
  Object.assign(owner, { t });
  Object.assign(member, { t });
  ownerId = (await owner.signup("owner")).id;
  await member.signup("member");
  boardId = (await owner.req("POST", "/api/boards", { title: "広場" })).json.board.id;
  await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-edit", slug: "plaza", guestPolicy: { canEdit: true, canEditOthers: true } });
  const a = connect(owner);
  await a.synced;
  getWidgetsMap(a.doc).set("keep", createWidgetMap(w(ownerId, { text: "大事なメモ" })));
  getWidgetsMap(a.doc).set("victim", createWidgetMap(w(ownerId, { x: 300 })));
  await new Promise((r) => setTimeout(r, 200));
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("moderation", () => {
  let vandal: Awaited<ReturnType<typeof guest>>;
  let vandalConn: ReturnType<Client["connect"]>;

  it("records who changed what, and shows it to the owner only", async () => {
    vandal = await guest();
    const nice = await guest();
    vandalConn = connect(vandal.c);
    const niceConn = connect(nice.c);
    const a = connect(owner);
    await Promise.all([vandalConn.synced, niceConn.synced, a.synced]);
    const ws = getWidgetsMap(vandalConn.doc);
    ws.set("spam1", createWidgetMap(w(vandal.id, { text: "spam" })));
    ws.set("spam2", createWidgetMap(w(vandal.id, { text: "spam" })));
    vandalConn.doc.transact(() => {
      ws.get("victim")!.set("x", 9999);
      ws.get("victim")!.set("updatedBy", vandal.id);
    });
    ws.delete("keep");
    getWidgetsMap(niceConn.doc).set("nice", createWidgetMap(w(nice.id, { text: "よろしく" })));
    await vandal.c.req("POST", `/api/boards/${boardId}/chat/room`, { body: "スパム" });
    await until(() => !getWidgetsMap(a.doc).has("keep") && getWidgetsMap(a.doc).has("nice"));

    expect((await member.req("GET", `/api/boards/${boardId}/activity`)).status).toBe(403);
    const act = await owner.req("GET", `/api/boards/${boardId}/activity`);
    const v = act.json.actors.find((x: { actorKey: string }) => x.actorKey === `g:${vandal.id}`);
    expect(v).toMatchObject({ guest: true, widgets: 4, created: 2 });
    expect(act.json.actors.some((x: { actorKey: string }) => x.actorKey === `g:${nice.id}`)).toBe(true);
  });

  it("reverts everything one guest did, leaving everyone else's work", async () => {
    const a = connect(owner);
    await a.synced;
    const r = await owner.req("POST", `/api/boards/${boardId}/revert`, { actorKey: `g:${vandal.id}`, deleteMessages: true });
    expect(r.status).toBe(200);
    expect(r.json.reverted).toMatchObject({ removed: 2, restored: 2, messages: 1 });
    await until(() => getWidgetsMap(a.doc).has("keep") && !getWidgetsMap(a.doc).has("spam1"));
    const ws = getWidgetsMap(a.doc);
    expect(ws.has("spam2")).toBe(false);
    expect(ws.get("victim")!.get("x")).toBe(300);
    expect(ws.has("nice")).toBe(true); // the other guest's sticky stays
    expect((await owner.req("GET", `/api/boards/${boardId}/chat/room`)).json.messages).toHaveLength(0);
    // the state before the revert is kept in history
    const hist = await owner.req("GET", `/api/boards/${boardId}/snapshots`);
    expect(hist.json.snapshots.some((s: { label: string }) => s.label === "一括取り消しの前")).toBe(true);
  });

  it("reverts from the writer's own baseline even when someone else wrote right after them", async () => {
    const a = connect(owner);
    await a.synced;
    const v = await guest();
    const other = await guest();
    const vc = connect(v.c);
    const oc = connect(other.c);
    await Promise.all([vc.synced, oc.synced]);
    // the vandal deletes a widget; the other guest writes immediately after,
    // before the change log is flushed (it is written every 2 s)
    getWidgetsMap(a.doc).set("precious", createWidgetMap(w(ownerId, { x: 500, text: "残したい" })));
    await until(() => getWidgetsMap(vc.doc).has("precious") && getWidgetsMap(oc.doc).has("precious"));
    getWidgetsMap(vc.doc).delete("precious");
    getWidgetsMap(vc.doc).set("junk", createWidgetMap(w(v.id, { text: "junk" })));
    await until(() => !getWidgetsMap(oc.doc).has("precious"));
    getWidgetsMap(oc.doc).set("fine", createWidgetMap(w(other.id, { text: "ok" })));
    await until(() => getWidgetsMap(a.doc).has("fine"));
    const r = await owner.req("POST", `/api/boards/${boardId}/revert`, { actorKey: `g:${v.id}` });
    expect(r.json.reverted).toMatchObject({ restored: 1, removed: 1 });
    await until(() => getWidgetsMap(a.doc).has("precious") && !getWidgetsMap(a.doc).has("junk"));
    expect(getWidgetsMap(a.doc).has("fine")).toBe(true);
  });

  it("bans a guest and their address, disconnecting them, but never members on that address", async () => {
    const r = await owner.req("POST", `/api/boards/${boardId}/bans`, { actorKey: `g:${vandal.id}`, includeIp: true, reason: "荒らし" });
    expect(r.json).toMatchObject({ ok: true, ipBanned: true });
    await until(() => vandalConn.closes.includes("access changed"));
    const again = connect(vandal.c);
    await until(() => again.authFailed() !== "");
    // a fresh guest identity from the same address is refused too
    const fresh = await guest();
    const f = connect(fresh.c);
    await until(() => f.authFailed() !== "");
    expect((await fresh.c.req("POST", `/api/boards/${boardId}/chat/room`, { body: "また来た" })).status).toBe(403);
    // members on the same address are unaffected (all test clients share 127.0.0.1)
    const m = connect(member);
    await m.synced;
    const bans = await owner.req("GET", `/api/boards/${boardId}/bans`);
    expect(bans.json.bans.map((b: { type: string }) => b.type).sort()).toEqual(["guest", "ip"]);
    for (const b of bans.json.bans) await owner.req("DELETE", `/api/boards/${boardId}/bans/${b.id}`);
    const after = connect(fresh.c);
    await after.synced;
  });

  it("refuses to ban the owner", async () => {
    expect((await owner.req("POST", `/api/boards/${boardId}/bans`, { actorKey: `u:${ownerId}` })).status).toBe(400);
  });

  it("takes reports from visitors and lets the owner resolve them", async () => {
    const g = await guest();
    expect((await g.c.req("POST", `/api/boards/${boardId}/reports`, { widgetId: "nice", reason: "不適切です" })).status).toBe(200);
    expect((await new Client(t).req("POST", `/api/boards/${boardId}/reports`, { reason: "対象なし" })).status).toBe(400);
    const list = await owner.req("GET", `/api/boards/${boardId}/reports`);
    expect(list.json.reports).toHaveLength(1);
    expect(list.json.reports[0]).toMatchObject({ widgetId: "nice", reason: "不適切です", boardTitle: "広場" });
    expect((await member.req("PATCH", `/api/reports/${list.json.reports[0].id}`, { status: "resolved" })).status).toBe(403);
    expect((await owner.req("PATCH", `/api/reports/${list.json.reports[0].id}`, { status: "resolved" })).status).toBe(200);
    expect((await owner.req("GET", `/api/boards/${boardId}/reports`)).json.reports).toHaveLength(0);
  });
});
