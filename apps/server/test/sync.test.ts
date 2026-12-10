import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import WS from "ws";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const bob = new Client(null as never);
const carol = new Client(null as never);
let ownerId = "";
let bobId = "";
let carolId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];

function w(by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> {
  return {
    type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
    text: "", v: 1, createdBy: by, createdAt: Date.now(), updatedBy: by, updatedAt: Date.now(), ...over,
  };
}
const connect = (c: Client, id = boardId) => {
  const x = c.connect(id);
  open.push(x);
  return x;
};
async function invite(role: "editor" | "viewer", who: Client) {
  const r = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
  await who.req("POST", `/api/invites/${r.json.invite.url.split("/invite/")[1]}/accept`);
}

beforeAll(async () => {
  t = await startServer();
  for (const c of [owner, bob, carol]) Object.assign(c, { t });
  ownerId = (await owner.signup("owner")).id;
  bobId = (await bob.signup("bob")).id;
  carolId = (await carol.signup("carol")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "sync" })).json.board.id;
  await invite("editor", bob);
  await invite("viewer", carol);
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("sync", () => {
  it("syncs edits between the owner and an editor (cookie auth)", async () => {
    const a = connect(owner);
    const b = connect(bob);
    await Promise.all([a.synced, b.synced]);
    getWidgetsMap(b.doc).set("w1", createWidgetMap(w(bobId)));
    await until(() => getWidgetsMap(a.doc).has("w1"));
  });

  it("refuses anonymous and non-member connections to a private board", async () => {
    const anon = connect(new Client(t));
    await until(() => anon.authFailed() !== "");
    const dave = new Client(t);
    await dave.signup("dave");
    const d = connect(dave);
    await until(() => d.authFailed() !== "");
  });

  it("refuses WebSocket connections from another origin", async () => {
    const code = await new Promise<number | string>((res) => {
      const ws = new WS(t.ws, { headers: { origin: "https://evil.example", cookie: owner.cookie } });
      ws.on("unexpected-response", (_req, r) => res(r.statusCode ?? 0));
      ws.on("open", () => res("open"));
      ws.on("error", () => {});
    });
    expect(code).toBe(403);
  });

  it("gives viewers a read-only connection", async () => {
    const a = connect(owner);
    const v = connect(carol);
    await Promise.all([a.synced, v.synced]);
    expect(getWidgetsMap(v.doc).has("w1")).toBe(true);
    getWidgetsMap(v.doc).set("v1", createWidgetMap(w(carolId)));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("v1")).toBe(false);
  });

  it("lets anyone view a link-shared board, read-only", async () => {
    await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "link" });
    const a = connect(owner);
    const anon = connect(new Client(t));
    await Promise.all([a.synced, anon.synced]);
    expect(getWidgetsMap(anon.doc).has("w1")).toBe(true);
    getWidgetsMap(anon.doc).set("x", createWidgetMap(w("anonymous")));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("x")).toBe(false);
    // making it private again disconnects the anonymous viewer, who cannot come back
    await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "private" });
    await until(() => anon.closes.includes("access changed"));
    const back = connect(new Client(t));
    await until(() => back.authFailed() !== "");
  });

  it("disconnects a member when they are removed", async () => {
    const b = connect(bob);
    await b.synced;
    const a = connect(owner);
    await a.synced;
    await owner.req("DELETE", `/api/boards/${boardId}/members/${bobId}`);
    await until(() => b.closes.includes("access changed"));
    // the closed client's later edits go nowhere
    getWidgetsMap(b.doc).set("after-kick", createWidgetMap(w(bobId)));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("after-kick")).toBe(false);
    // and a new connection is refused
    const again = connect(bob);
    await until(() => again.authFailed() !== "");
    await invite("editor", bob); // restore for later tests
  });

  it("rejects writes the guard forbids, and locks out repeat offenders", async () => {
    const a = connect(owner);
    await a.synced;
    getWidgetsMap(a.doc).set("L", createWidgetMap(w(ownerId, { locked: true })));
    for (let i = 0; i < 2; i++) {
      const b = connect(bob);
      await b.synced;
      await until(() => getWidgetsMap(b.doc).has("L"));
      const L = getWidgetsMap(b.doc).get("L")!;
      b.doc.transact(() => {
        L.set("x", 10 + i);
        L.set("updatedBy", bobId);
      });
      await until(() => b.rejections.length > 0);
      expect(b.rejections[0]).toMatch(/locked/);
      b.provider.destroy();
    }
    expect(getWidgetsMap(a.doc).get("L")!.get("x")).toBe(0);
    const again = connect(bob);
    await until(() => again.authFailed() !== "");
    const stats = await owner.req("GET", "/api/admin/stats"); // owner is the first user = admin
    expect(stats.json.rejected).toBeGreaterThanOrEqual(2);
  });

  it("only the owner may change board meta in the doc", async () => {
    const e = connect(carol); // viewer: read-only, can't even try
    await e.synced;
    const a = connect(owner);
    await a.synced;
    getMetaMap(a.doc).set("initialView", { x: 1, y: 2, zoom: 1 });
    await until(() => (getMetaMap(e.doc).get("initialView") as { x: number } | undefined)?.x === 1);
  });

  it("persists the board across a server restart", async () => {
    const a = connect(owner);
    await a.synced;
    getWidgetsMap(a.doc).set("persist", createWidgetMap(w(ownerId, { x: 42 })));
    await new Promise((r) => setTimeout(r, 300));
    open.forEach((o) => o.provider.destroy());
    open.length = 0;
    await t.restart(); // close() stores open boards immediately
    const again = connect(owner);
    await again.synced;
    expect(getWidgetsMap(again.doc).get("persist")?.get("x")).toBe(42);
    expect(getWidgetsMap(again.doc).has("w1")).toBe(true);
  });
});
