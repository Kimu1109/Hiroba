import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
const viewer = new Client(null as never);
const stranger = new Client(null as never);
let boardId = "";
const path = (p = "") => `/api/boards/${boardId}/comments${p}`;
const threads = async (c: Client) => (await c.req("GET", path())).json;

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [editor, "editor"], [viewer, "viewer"], [stranger, "stranger"]] as const) {
    Object.assign(c, { t });
    await c.signup(n);
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "コメント" })).json.board.id;
  for (const [c, role] of [[editor, "editor"], [viewer, "viewer"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
});
afterAll(() => t.stop());

describe("comments", () => {
  let threadId = "";

  it("lets members (viewers too) start threads on a widget or a point, and keeps strangers out", async () => {
    const r = await viewer.req("POST", path(), { widgetId: "w1", x: 100, y: 50, body: "  ここの文言、確認したいです  " });
    expect(r.status).toBe(200);
    threadId = r.json.id;
    expect((await owner.req("POST", path(), { x: -300, y: 400, body: "空いている場所へのメモ" })).status).toBe(200);
    expect((await stranger.req("GET", path())).status).toBe(404);
    expect((await stranger.req("POST", path(), { x: 0, y: 0, body: "x" })).status).toBe(404);
    expect((await new Client(t).req("POST", path(), { x: 0, y: 0, body: "x" })).status).toBe(404);
    expect((await viewer.req("POST", path(), { x: 0, y: 0, body: "" })).status).toBe(400);
    expect((await viewer.req("POST", path(), { x: 1e12, y: 0, body: "far" })).status).toBe(400);

    const j = await threads(editor);
    expect(j.threads).toHaveLength(2);
    expect(j.threads[0]).toMatchObject({ id: threadId, widgetId: "w1", x: 100, y: 50, resolved: false, comments: [{ author: "viewer", body: "ここの文言、確認したいです" }] });
    expect(j.threads[1]).toMatchObject({ widgetId: null, comments: [{ author: "owner" }] });
  });

  it("pushes a hint to everyone with the board open", async () => {
    const x = editor.connect(boardId);
    await x.synced;
    await owner.req("POST", path(`/${threadId}/replies`), { body: "見ておきます" });
    await until(() => x.events.some((e) => e.type === "comments"));
    x.provider.destroy();
    expect((await threads(viewer)).threads[0].comments.map((c: { body: string }) => c.body)).toEqual(["ここの文言、確認したいです", "見ておきます"]);
  });

  it("resolves: participants and editors may, others may not; a reply reopens", async () => {
    const other = (await threads(owner)).threads[1].id;
    expect((await viewer.req("PATCH", path(`/${other}`), { resolved: true })).status).toBe(403); // not in that thread
    expect((await viewer.req("PATCH", path(`/${threadId}`), { resolved: true })).status).toBe(200);
    expect((await editor.req("PATCH", path(`/${other}`), { resolved: true })).status).toBe(200);
    expect((await threads(owner)).threads.map((x: { resolved: boolean }) => x.resolved)).toEqual([true, true]);
    await editor.req("POST", path(`/${threadId}/replies`), { body: "まだです" });
    expect((await threads(owner)).threads[0].resolved).toBe(false);
  });

  it("deletes: authors their own, the owner any; an empty thread disappears", async () => {
    const th = (await threads(owner)).threads[0];
    const [first, second] = th.comments;
    expect((await editor.req("DELETE", path(`/${threadId}/${first.id}`))).status).toBe(404); // not theirs
    expect((await viewer.req("DELETE", path(`/${threadId}/${first.id}`))).status).toBe(200);
    expect((await owner.req("DELETE", path(`/${threadId}/${second.id}`))).status).toBe(200);
    const left = (await threads(owner)).threads[0].comments;
    expect(left.map((c: { body: string }) => c.body)).toEqual(["まだです"]);
    await editor.req("DELETE", path(`/${threadId}/${left[0].id}`));
    expect((await threads(owner)).threads.map((x: { id: string }) => x.id)).not.toContain(threadId);
  });

  it("remembers where each member last read", async () => {
    expect((await threads(viewer)).readAt).toBeNull();
    await viewer.req("POST", path("/read"));
    const at = (await threads(viewer)).readAt;
    expect(Date.parse(at)).toBeGreaterThan(Date.now() - 10_000);
    expect((await threads(owner)).readAt).toBeNull(); // per person
  });

  it("follows the guest policy on public-edit boards", async () => {
    await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-edit", slug: `comments-${Date.now()}` });
    const g = new Client(t);
    await g.req("POST", "/api/guest");
    expect((await g.req("POST", path(), { x: 0, y: 0, body: "ゲストです" })).status).toBe(200);
    await owner.req("PATCH", `/api/boards/${boardId}`, { guestPolicy: { canChat: false } });
    expect((await g.req("POST", path(), { x: 0, y: 0, body: "だめ" })).status).toBe(403);
    expect((await g.req("GET", path())).status).toBe(200); // still readable
  });
});
