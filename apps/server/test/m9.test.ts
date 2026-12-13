import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const bob = new Client(null as never); // editor
const carol = new Client(null as never); // viewer
let ownerId = "";
let bobId = "";
let carolId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const w = (by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 10, y: 10, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
});
const connect = (c: Client, id = boardId) => {
  const x = c.connect(id);
  open.push(x);
  return x;
};
const invite = async (c: Client, role: "editor" | "participant" | "viewer") => {
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
  await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
};
let ownerConn: ReturnType<typeof connect>;

beforeAll(async () => {
  t = await startServer();
  for (const c of [owner, bob, carol]) Object.assign(c, { t });
  ownerId = (await owner.signup("owner")).id;
  bobId = (await bob.signup("bob")).id;
  carolId = (await carol.signup("carol")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "ふりかえり" })).json.board.id;
  await invite(bob, "editor");
  await invite(carol, "participant"); // M11 (D79): today's viewers are participants
  ownerConn = connect(owner);
  await ownerConn.synced;
  const ws = getWidgetsMap(ownerConn.doc);
  ws.set("P", createWidgetMap(w(ownerId, { type: "vote", props: { question: "どれにする?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }], maxChoices: 2, anonymous: false, showResults: "always", closed: false } })));
  ws.set("S", createWidgetMap(w(ownerId, { text: "付箋" })));
  ws.set("S2", createWidgetMap(w(ownerId, { x: 2000, y: 2000, text: "外" })));
  ws.set("F", createWidgetMap(w(ownerId, { type: "frame", x: 0, y: 0, w: 800, h: 800, props: { title: "枠", showInToc: true } })));
  await new Promise((r) => setTimeout(r, 300));
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("polls (D64)", () => {
  it("lets members vote up to the limit, and viewers too", async () => {
    const vote = (c: Client, optionId: string) => c.req("PUT", `/api/boards/${boardId}/polls/P/votes`, { optionId });
    expect((await vote(carol, "a")).status).toBe(200);
    expect((await vote(carol, "b")).status).toBe(200);
    const third = await vote(carol, "c");
    expect(third.status).toBe(409);
    expect((await vote(carol, "x")).status).toBe(400);
    expect((await vote(bob, "a")).json.counts).toEqual({ a: 2, b: 1, c: 0 });
    // the same option twice is one vote
    expect((await vote(bob, "a")).json.counts.a).toBe(2);
    const r = await owner.req("GET", `/api/boards/${boardId}/polls/P/votes`);
    expect(r.json).toMatchObject({ voters: 2, mine: [], names: { a: ["carol", "bob"], b: ["carol"], c: [] } });
    expect((await carol.req("DELETE", `/api/boards/${boardId}/polls/P/votes/b`)).json.mine).toEqual(["a"]);
    // not logged in: read only
    const anon = new Client(t);
    expect((await anon.req("PUT", `/api/boards/${boardId}/polls/P/votes`, { optionId: "a" })).status).toBe(404); // private board: not even visible
  });

  it("keeps a secret ballot secret from everyone, and hides results until the right time", async () => {
    const ws = getWidgetsMap(ownerConn.doc);
    const m = ws.get("P")!;
    m.set("props", { ...(m.get("props") as object), anonymous: true, showResults: "after-close" });
    await new Promise((r) => setTimeout(r, 300));
    const asOwner = await owner.req("GET", `/api/boards/${boardId}/polls/P/votes`);
    expect(asOwner.json.names).toBeNull(); // not even the owner
    expect(asOwner.json.counts).not.toBeNull(); // editors manage the poll
    const asViewer = await carol.req("GET", `/api/boards/${boardId}/polls/P/votes`);
    expect(asViewer.json).toMatchObject({ counts: null, names: null, mine: ["a"] });
    const csv = await owner.req("GET", `/api/boards/${boardId}/polls/P/export.csv`);
    expect(csv.status).toBe(200);
    expect(csv.json).toContain("選択肢");
    expect(csv.json).not.toContain("bob");
    expect((await carol.req("GET", `/api/boards/${boardId}/polls/P/export.csv`)).status).toBe(403);
    // closing: nobody changes their vote, everyone sees the counts
    m.set("props", { ...(m.get("props") as object), closed: true });
    await new Promise((r) => setTimeout(r, 300));
    expect((await carol.req("PUT", `/api/boards/${boardId}/polls/P/votes`, { optionId: "c" })).status).toBe(409);
    expect((await carol.req("GET", `/api/boards/${boardId}/polls/P/votes`)).json.counts).toEqual({ a: 2, b: 0, c: 0 });
  });

  it("forgets the votes of a removed option, and of a deleted poll", async () => {
    const ws = getWidgetsMap(ownerConn.doc);
    const m = ws.get("P")!;
    m.set("props", { ...(m.get("props") as object), closed: false, options: [{ id: "b", label: "B" }, { id: "c", label: "C" }], maxChoices: 1 });
    await new Promise((r) => setTimeout(r, 300));
    expect((await owner.req("GET", `/api/boards/${boardId}/polls/P/votes`)).json.counts).toEqual({ b: 0, c: 0 });
    expect((await owner.req("POST", `/api/boards/${boardId}/polls/P/prune`)).status).toBe(200);
    // single choice: a new vote moves
    await bob.req("PUT", `/api/boards/${boardId}/polls/P/votes`, { optionId: "b" });
    expect((await bob.req("PUT", `/api/boards/${boardId}/polls/P/votes`, { optionId: "c" })).json).toMatchObject({ mine: ["c"], counts: { b: 0, c: 1 } });
    ws.delete("P");
    await new Promise((r) => setTimeout(r, 300));
    // kept for 10 minutes after the delete (D73), then gone
    await t.server.sync.sweepDeleted();
    expect(await t.server.db.query("SELECT * FROM poll_votes WHERE board_id = $1", [boardId])).not.toHaveLength(0);
    await t.server.sync.sweepDeleted(0);
    const rows = await t.server.db.query("SELECT * FROM poll_votes WHERE board_id = $1", [boardId]);
    expect(rows).toHaveLength(0);
  });
});

describe("reactions (D66)", () => {
  it("one of each emoji per person, viewers included, pushed to everyone", async () => {
    const r = await carol.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👍" });
    expect(r.status).toBe(200);
    await carol.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👍" });
    await bob.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👍" });
    expect((await bob.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "💩" })).status).toBe(400);
    expect((await bob.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "missing", emoji: "🎉" })).status).toBe(404);
    const all = await carol.req("GET", `/api/boards/${boardId}/reactions`);
    expect(all.json.reactions.S["👍"].map((x: { name: string }) => x.name)).toEqual(["carol", "bob"]);
    expect(all.json.me).toBe(`user:${carolId}`);
    await until(() => ownerConn.events.some((e) => e.type === "reactions" && e.widgetId === "S"));
    await carol.req("DELETE", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👍" });
    expect((await carol.req("GET", `/api/boards/${boardId}/reactions`)).json.reactions.S["👍"]).toHaveLength(1);
  });

  it("can be turned off for the board", async () => {
    getMetaMap(ownerConn.doc).set("reactions", false);
    await new Promise((r) => setTimeout(r, 300));
    expect((await bob.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "🎉" })).status).toBe(403);
    getMetaMap(ownerConn.doc).set("reactions", true);
    await new Promise((r) => setTimeout(r, 300));
  });
});

describe("dot votes (D67)", () => {
  it("gives each person their points, inside the chosen frame, hidden until the end", async () => {
    expect((await carol.req("POST", `/api/boards/${boardId}/dot-votes`, { perPerson: 2, maxPerWidget: null, hideCounts: true, frameId: null })).status).toBe(403);
    const s = await bob.req("POST", `/api/boards/${boardId}/dot-votes`, { perPerson: 2, maxPerWidget: null, hideCounts: true, frameId: "F" });
    expect(s.json.session).toMatchObject({ active: true, perPerson: 2 });
    expect((await bob.req("POST", `/api/boards/${boardId}/dot-votes`, { perPerson: 2, maxPerWidget: null, hideCounts: false, frameId: null })).status).toBe(409);
    const put = (c: Client, wid: string) => c.req("PUT", `/api/boards/${boardId}/dot-votes/current/${wid}`);
    expect((await put(carol, "S")).json).toMatchObject({ left: 1, mine: { S: 1 }, counts: null });
    expect((await put(carol, "S2")).status).toBe(400); // outside the frame
    expect((await put(carol, "S")).json.left).toBe(0);
    expect((await put(carol, "S")).status).toBe(409);
    expect((await carol.req("DELETE", `/api/boards/${boardId}/dot-votes/current/S`)).json.left).toBe(1);
    await put(bob, "S");
    expect((await owner.req("PATCH", `/api/boards/${boardId}/dot-votes/current`, { action: "end" })).json).toMatchObject({ session: { active: false }, counts: { S: 2 }, voters: 2 });
    expect((await put(carol, "S")).status).toBe(409);
    expect((await owner.req("DELETE", `/api/boards/${boardId}/dot-votes/current`)).json.session).toBeNull();
  });

  it("caps points per widget when asked", async () => {
    await bob.req("POST", `/api/boards/${boardId}/dot-votes`, { perPerson: 5, maxPerWidget: 1, hideCounts: false, frameId: null });
    expect((await carol.req("PUT", `/api/boards/${boardId}/dot-votes/current/S`)).json.counts).toEqual({ S: 1 });
    expect((await carol.req("PUT", `/api/boards/${boardId}/dot-votes/current/S`)).status).toBe(409);
    await bob.req("PATCH", `/api/boards/${boardId}/dot-votes/current`, { action: "end" });
  });
});

describe("checklists and timers (D63, D65)", () => {
  it("notifies the person a checklist item is assigned to (not the one who assigned it)", async () => {
    const b = connect(bob);
    await b.synced;
    const ws = getWidgetsMap(b.doc);
    ws.set("T", createWidgetMap(w(bobId, { type: "todo", props: { title: "宿題" }, items: { i1: { text: "資料を作る", done: false, order: "a0" } } })));
    await new Promise((r) => setTimeout(r, 200));
    const items = ws.get("T")!.get("items") as Y.Map<unknown>;
    b.doc.transact(() => {
      items.set("i1", { text: "資料を作る", done: false, order: "a0", assignee: carolId });
      items.set("i2", { text: "自分の分", done: false, order: "a1", assignee: bobId });
    });
    await new Promise((r) => setTimeout(r, 600));
    const n = (await carol.req("GET", "/api/notifications")).json.notifications;
    expect(n[0]).toMatchObject({ kind: "assigned", excerpt: "資料を作る", threadId: "T" });
    expect((await bob.req("GET", "/api/notifications")).json.notifications).toHaveLength(0);
    expect(b.rejections).toHaveLength(0);
  });

  it("tells the time and refuses a timer started on a wrong clock", async () => {
    const r = await new Client(t).req("GET", "/api/time");
    expect(Math.abs(r.json.now - Date.now())).toBeLessThan(2000);
    const b = connect(bob);
    await b.synced;
    const ws = getWidgetsMap(b.doc);
    ws.set("TM", createWidgetMap(w(bobId, { type: "timer", props: { mode: "countdown", durationMs: 60_000, state: "running", elapsedMs: 0, startedAt: Date.now() - 3_600_000 } })));
    await until(() => b.rejections.length > 0);
    expect(b.rejections[0]).toMatch(/timer start/);
  });
});

describe("guests on a public-edit board (canVote, canReact)", () => {
  it("vote and react only as the guest policy allows", async () => {
    const r = await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-edit", slug: `m9-${Date.now()}`, guestPolicy: { canVote: false, canReact: true } });
    expect(r.json.board.guestPolicy).toMatchObject({ canVote: false, canReact: true });
    getWidgetsMap(ownerConn.doc).set("P2", createWidgetMap(w(ownerId, { type: "vote", props: { question: "?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], maxChoices: 1, anonymous: true, showResults: "always", closed: false } })));
    await new Promise((res) => setTimeout(res, 300));
    const anon = new Client(t);
    expect((await anon.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👀" })).status).toBe(401); // no identity yet
    const g = new Client(t);
    await g.req("POST", "/api/guest");
    expect((await g.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👀" })).status).toBe(200);
    expect((await g.req("PUT", `/api/boards/${boardId}/polls/P2/votes`, { optionId: "a" })).status).toBe(403);
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canVote: true } });
    expect((await g.req("PUT", `/api/boards/${boardId}/polls/P2/votes`, { optionId: "a" })).json.counts).toEqual({ a: 1, b: 0 });
    // everyone can read the result; nobody learns who voted
    expect((await anon.req("GET", `/api/boards/${boardId}/polls/P2/votes`)).json).toMatchObject({ counts: { a: 1, b: 0 }, names: null, mine: [] });
  });
});
