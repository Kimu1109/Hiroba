import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
const viewer = new Client(null as never);
const stranger = new Client(null as never);
const ids: Record<string, string> = {};
let boardId = "";
const inbox = async (c: Client) => (await c.req("GET", "/api/notifications")).json as { unread: number; notifications: { id: string; kind: string; actor: string; excerpt: string; boardTitle: string; threadId: string; read: boolean }[] };

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [editor, "editor"], [viewer, "viewer"], [stranger, "stranger"]] as const) {
    Object.assign(c, { t });
    ids[n] = (await c.signup(n)).id;
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "相談" })).json.board.id;
  for (const [c, role] of [[editor, "editor"], [viewer, "viewer"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
});
afterAll(() => t.stop());

describe("mentions and notifications", () => {
  let threadId = "";

  it("notifies the people @mentioned who can see the board, and nobody else", async () => {
    const r = await viewer.req("POST", `/api/boards/${boardId}/comments`, { x: 0, y: 0, body: "@editor さん、確認お願いします", mentions: [ids.editor, ids.stranger, ids.viewer] });
    threadId = r.json.id;
    const e = await inbox(editor);
    expect(e.unread).toBe(1);
    expect(e.notifications[0]).toMatchObject({ kind: "mention", actor: "viewer", boardTitle: "相談", threadId, read: false });
    expect(e.notifications[0]!.excerpt).toContain("確認お願いします");
    expect((await inbox(stranger)).notifications).toEqual([]); // cannot see the board
    expect((await inbox(viewer)).notifications).toEqual([]); // never yourself
    expect((await inbox(owner)).notifications).toEqual([]); // not mentioned, not in the thread
    // the mention is kept on the comment (for highlighting), without the people who cannot see the board
    const c = (await owner.req("GET", `/api/boards/${boardId}/comments`)).json.threads[0].comments[0];
    expect(c.mentions).toEqual([ids.editor, ids.viewer]);
  });

  it("tells earlier participants about replies", async () => {
    await owner.req("POST", `/api/boards/${boardId}/comments/${threadId}/replies`, { body: "見ました", mentions: [] });
    expect((await inbox(viewer)).notifications.map((n) => n.kind)).toEqual(["reply"]);
    expect((await inbox(editor)).unread).toBe(1); // a mention is not taking part: no reply notification
    await editor.req("POST", `/api/boards/${boardId}/comments/${threadId}/replies`, { body: "@owner 了解です", mentions: [ids.owner] });
    expect((await inbox(owner)).notifications.map((n) => n.kind)).toEqual(["mention"]); // mention wins over reply
    expect((await inbox(viewer)).notifications.map((n) => n.kind)).toEqual(["reply", "reply"]);
  });

  it("marks some or all as read", async () => {
    const v = await inbox(viewer);
    await viewer.req("POST", "/api/notifications/read", { ids: [v.notifications[0]!.id] });
    expect((await inbox(viewer)).unread).toBe(1);
    await viewer.req("POST", "/api/notifications/read", {});
    expect((await inbox(viewer)).unread).toBe(0);
    // someone else's ids do nothing
    await stranger.req("POST", "/api/notifications/read", { ids: [(await inbox(owner)).notifications[0]!.id] });
    expect((await inbox(owner)).unread).toBe(1);
  });

  it("hides notifications from boards one can no longer open", async () => {
    await owner.req("DELETE", `/api/boards/${boardId}/members/${ids.editor}`);
    expect((await inbox(editor)).notifications).toEqual([]);
    expect((await new Client(t).req("GET", "/api/notifications")).status).toBe(401);
  });
});
