import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWidgetMap, getWidgetsMap } from "@hiroba/shared";
import { Client, startServer, type TestServer } from "./helpers.ts";

/** The inbox (M6), fed by sticky-note replies since M11 (D77). */
let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
const part = new Client(null as never);
const stranger = new Client(null as never);
const ids: Record<string, string> = {};
let boardId = "";
type Inbox = { unread: number; notifications: { id: string; kind: string; actor: string; excerpt: string; subject: string; boardTitle: string; threadId: string; itemId: string; read: boolean }[] };
const inbox = async (c: Client) => (await c.req("GET", "/api/notifications")).json as Inbox;
const reply = (c: Client, body: Record<string, unknown>) => c.req("POST", `/api/boards/${boardId}/replies`, body);

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [editor, "editor"], [part, "part"], [stranger, "stranger"]] as const) {
    Object.assign(c, { t });
    ids[n] = (await c.signup(n)).id;
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "相談" })).json.board.id;
  for (const [c, role] of [[editor, "editor"], [part, "participant"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
  // the owner's sticky
  const c = owner.connect(boardId);
  await c.synced;
  getWidgetsMap(c.doc).set("S", createWidgetMap({ type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {}, text: "新しいロゴの案", v: 1, createdBy: ids.owner!, createdAt: 1, updatedBy: ids.owner!, updatedAt: 1 }));
  await new Promise((r) => setTimeout(r, 300));
  c.provider.destroy();
});
afterAll(() => t.stop());

describe("reply notifications (D77)", () => {
  let first = "";

  it("tells whoever made the widget, and the people @mentioned who can see the reply", async () => {
    const r = await reply(part, { to: "S", text: "@editor さん、どう思います?", mentions: [ids.editor, ids.stranger, ids.part] });
    expect(r.status).toBe(200);
    first = r.json.reply.id;
    const e = await inbox(editor);
    expect(e.unread).toBe(1);
    expect(e.notifications[0]).toMatchObject({ kind: "sticky_mention", actor: "part", boardTitle: "相談", threadId: "S", itemId: first, read: false });
    expect(e.notifications[0]!.excerpt).toContain("どう思います");
    const o = await inbox(owner);
    expect(o.notifications[0]).toMatchObject({ kind: "sticky_target", subject: "新しいロゴの案" });
    expect((await inbox(stranger)).notifications).toEqual([]); // cannot see the board
    expect((await inbox(part)).notifications).toEqual([]); // never yourself
  });

  it("tells the author of the reply answered; one notice per person, the strongest reason", async () => {
    await reply(owner, { to: first, text: "@part いいと思う", mentions: [ids.part] });
    expect((await inbox(part)).notifications.map((n) => n.kind)).toEqual(["sticky_mention"]); // mention wins over "your reply"
    await reply(editor, { to: first, text: "賛成" });
    expect((await inbox(part)).notifications.map((n) => n.kind)).toEqual(["sticky_parent", "sticky_mention"]);
  });

  it("watching and muting a widget", async () => {
    expect((await editor.req("PUT", `/api/boards/${boardId}/widgets/S/watch`, { mode: "watch" })).status).toBe(200);
    expect((await owner.req("PUT", `/api/boards/${boardId}/widgets/S/watch`, { mode: "mute" })).status).toBe(200);
    const before = (await inbox(owner)).notifications.length;
    await reply(part, { to: "S", text: "もう一案" });
    expect((await inbox(editor)).notifications[0]).toMatchObject({ kind: "sticky_watch", subject: "新しいロゴの案" });
    expect((await inbox(owner)).notifications.length).toBe(before); // muted: not even as the widget's maker
    expect((await owner.req("GET", `/api/boards/${boardId}/replies/me`)).json.watches).toEqual({ S: "mute" });
    await owner.req("DELETE", `/api/boards/${boardId}/widgets/S/watch`);
    await reply(part, { to: "S", text: "さらに" });
    expect((await inbox(owner)).notifications.length).toBe(before + 1);
  });

  it("marks some or all as read", async () => {
    const v = await inbox(part);
    await part.req("POST", "/api/notifications/read", { ids: [v.notifications[0]!.id] });
    expect((await inbox(part)).unread).toBe(1);
    await part.req("POST", "/api/notifications/read", {});
    expect((await inbox(part)).unread).toBe(0);
    // someone else's ids do nothing
    const o = await inbox(owner);
    await stranger.req("POST", "/api/notifications/read", { ids: [o.notifications[0]!.id] });
    expect((await inbox(owner)).unread).toBe(o.unread);
  });

  it("hides notifications from boards one can no longer open", async () => {
    await owner.req("DELETE", `/api/boards/${boardId}/members/${ids.editor}`);
    expect((await inbox(editor)).notifications).toEqual([]);
    expect((await new Client(t).req("GET", "/api/notifications")).status).toBe(401);
  });
});
