import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { createBoardServer } from "../src/board-server.ts";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";

let url = "";
const boot = createBoardServer({ port: 0 });
const open: HocuspocusProvider[] = [];

beforeAll(async () => {
  await boot.server.listen();
  url = `ws://127.0.0.1:${boot.server.address.port}`;
});
afterAll(async () => {
  open.forEach((p) => p.destroy());
  await boot.server.destroy();
});

function connect(board: string, token: string) {
  const doc = new Y.Doc();
  const rejections: string[] = [];
  let authFailed = "";
  const provider = new HocuspocusProvider({
    url,
    name: board,
    document: doc,
    token,
    onStateless: ({ payload }) => {
      const m = JSON.parse(payload);
      if (m.type === "rejected") rejections.push(m.reason);
    },
    onAuthenticationFailed: ({ reason }) => {
      authFailed = reason;
    },
  });
  open.push(provider);
  const synced = new Promise<void>((res) => provider.on("synced", () => res()));
  return { doc, provider, synced, rejections, authFailed: () => authFailed };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
  return Date.now() - t0;
};

function w(by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> {
  return {
    type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
    text: "", v: 1, createdBy: by, createdAt: Date.now(), updatedBy: by, updatedAt: Date.now(), ...over,
  };
}

describe("board server", () => {
  it("syncs a valid edit between two clients", async () => {
    const a = connect("b1", "dev:owner:alice");
    const b = connect("b1", "dev:editor:bob");
    await Promise.all([a.synced, b.synced]);
    expect(getMetaMap(a.doc).get("visibility")).toBe("link"); // server seed
    const t0 = performance.now();
    getWidgetsMap(b.doc).set("w1", createWidgetMap(w("bob")));
    await until(() => getWidgetsMap(a.doc).has("w1"));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(b.rejections).toEqual([]);
  });

  it("rejects an edit to a locked widget and keeps it off other clients", async () => {
    const a = connect("b2", "dev:owner:alice");
    const b = connect("b2", "dev:editor:bob");
    await Promise.all([a.synced, b.synced]);
    getWidgetsMap(a.doc).set("L", createWidgetMap(w("alice", { locked: true })));
    await until(() => getWidgetsMap(b.doc).has("L"));

    const before = boot.stats.rejected;
    const m = getWidgetsMap(b.doc).get("L")!;
    b.doc.transact(() => { m.set("x", 999); m.set("updatedBy", "bob"); });
    await until(() => b.rejections.length > 0);
    expect(b.rejections[0]).toMatch(/locked/);
    expect(boot.stats.rejected).toBe(before + 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(getWidgetsMap(a.doc).get("L")!.get("x")).toBe(0);

    // client recovers by starting from a fresh doc: it gets the server state
    b.provider.destroy();
    const b2 = connect("b2", "dev:editor:bob");
    await b2.synced;
    expect(getWidgetsMap(b2.doc).get("L")!.get("x")).toBe(0);
    // and can keep editing other things
    getWidgetsMap(b2.doc).set("ok", createWidgetMap(w("bob")));
    await until(() => getWidgetsMap(a.doc).has("ok"));
  });

  it("ignores writes from viewers", async () => {
    const a = connect("b3", "dev:owner:alice");
    const v = connect("b3", "dev:viewer:val");
    await Promise.all([a.synced, v.synced]);
    getWidgetsMap(v.doc).set("v1", createWidgetMap(w("val")));
    await new Promise((r) => setTimeout(r, 300));
    expect(getWidgetsMap(a.doc).has("v1")).toBe(false);
  });

  it("enforces the guest policy set by the owner", async () => {
    const a = connect("b4", "dev:owner:alice");
    const g = connect("b4", "dev:guest:g1");
    await Promise.all([a.synced, g.synced]);
    // default policy: guests cannot edit
    getWidgetsMap(g.doc).set("g1", createWidgetMap(w("g1")));
    await until(() => g.rejections.length > 0);
    expect(g.rejections[0]).toMatch(/guests cannot edit/);
    expect(getWidgetsMap(a.doc).has("g1")).toBe(false);

    // owner opens the board to guests inside a frame
    a.doc.transact(() => {
      getWidgetsMap(a.doc).set("F", createWidgetMap(w("alice", { type: "frame", w: 500, h: 500, text: undefined, props: { title: "guests", showInToc: true } })));
      getMetaMap(a.doc).set("visibility", "public-edit");
      getMetaMap(a.doc).set("guestPolicy", { ...getMetaMap(a.doc).get("guestPolicy") as object, canEdit: true, editableFrameIds: ["F"] });
    });
    const g2 = connect("b4", "dev:guest:g2");
    await g2.synced;
    await until(() => getWidgetsMap(g2.doc).has("F"));
    getWidgetsMap(g2.doc).set("in", createWidgetMap(w("g2", { x: 10, y: 10 })));
    await until(() => getWidgetsMap(a.doc).has("in"));
    getWidgetsMap(g2.doc).set("out", createWidgetMap(w("g2", { x: 900 })));
    await until(() => g2.rejections.length > 0);
    expect(g2.rejections[0]).toMatch(/guest editable area/);
    expect(getWidgetsMap(a.doc).has("out")).toBe(false);
  });

  it("locks out a user who keeps sending rejected updates", async () => {
    const a = connect("b5", "dev:owner:alice");
    await a.synced;
    getWidgetsMap(a.doc).set("L", createWidgetMap(w("alice", { locked: true })));
    for (let i = 0; i < 2; i++) {
      const m = connect("b5", "dev:editor:mallet");
      await m.synced;
      await until(() => getWidgetsMap(m.doc).has("L"));
      const L = getWidgetsMap(m.doc).get("L")!;
      m.doc.transact(() => { L.set("x", 1 + i); L.set("updatedBy", "mallet"); });
      await until(() => m.rejections.length > 0);
      m.provider.destroy();
    }
    // second rejection -> cooldown: the next connection is refused at auth
    const again = connect("b5", "dev:editor:mallet");
    await until(() => again.authFailed() !== "");
    expect(again.authFailed()).toBe("permission-denied"); // Hocuspocus hides the server-side reason
  });
});
