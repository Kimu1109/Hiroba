import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createWidgetMap, docFromState, getWidgetsMap, widgetToJSON, type ReplyProps } from "@hiroba/shared";
import { Client, startServer, type TestServer } from "./helpers.ts";
import { migrateComments } from "../src/comment-migration.ts";

/** D78: comments (M4) become members-only replies. */
let t: TestServer;
const owner = new Client(null as never);
const part = new Client(null as never);
const ids: Record<string, string> = {};
let boardId = "";

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [part, "part"]] as const) {
    Object.assign(c, { t });
    ids[n] = (await c.signup(n)).id;
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "移行" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "participant" });
  await part.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  // a board with one sticky, stored without opening it
  const doc = new Y.Doc();
  getWidgetsMap(doc).set("S", createWidgetMap({ type: "sticky", x: 100, y: 50, w: 160, h: 160, rotation: 0, z: "a0", locked: false, style: {}, props: {}, text: "案", v: 1, createdBy: ids.owner!, createdAt: 1, updatedBy: ids.owner!, updatedAt: 1 }));
  const db = t.server.db;
  await db.query("INSERT INTO board_docs (board_id, state) VALUES ($1, $2) ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state", [boardId, Buffer.from(Y.encodeStateAsUpdate(doc))]);
  // comments as M4 left them: a thread on the sticky (resolved), one on a place
  await db.query("INSERT INTO comment_threads (id, board_id, widget_id, x, y, resolved_at) VALUES ('T1', $1, 'S', 0, 0, now()), ('T2', $1, NULL, 900, 700, NULL)", [boardId]);
  await db.query(
    `INSERT INTO comments (id, thread_id, board_id, user_id, author_name, body, mentions, created_at) VALUES
      ('C1', 'T1', $1, $2, 'owner', '色はどうする?', '{}', now() - interval '3 minutes'),
      ('C2', 'T1', $1, $3, 'part', '@owner 青がいい', ARRAY[$2], now() - interval '2 minutes'),
      ('C3', 'T2', $1, $3, 'part', 'ここに何か置きたい', '{}', now() - interval '1 minute')`,
    [boardId, ids.owner, ids.part],
  );
  await db.query("INSERT INTO notifications (id, user_id, kind, board_id, thread_id, comment_id, actor_name, excerpt) VALUES ('N1', $1, 'mention', $2, 'T1', 'C2', 'part', '青がいい')", [ids.owner, boardId]);
});
afterAll(() => t.stop());

describe("moving comments to replies (D78)", () => {
  it("turns threads into members-only replies, once", async () => {
    expect(await migrateComments(t.server.db)).toBe(3);
    expect(await migrateComments(t.server.db)).toBe(0);
    const row = await t.server.db.one<{ state: Buffer }>("SELECT state FROM board_member_docs WHERE board_id = $1", [boardId]);
    const w = getWidgetsMap(docFromState(new Uint8Array(row!.state)));
    const c1 = widgetToJSON("C1", w.get("C1")!);
    const c2 = widgetToJSON("C2", w.get("C2")!);
    const c3 = widgetToJSON("C3", w.get("C3")!);
    // the first comment hangs on the widget, the rest answer it; resolved stays resolved
    expect(c1).toMatchObject({ type: "reply", reply: { to: "S", root: "C1", attached: true }, createdBy: ids.owner });
    expect(c1.reply!.resolvedAt).toBeGreaterThan(0);
    expect(c2.reply).toMatchObject({ to: "C1", root: "C1", attached: true });
    expect((c2.props as unknown as ReplyProps).mentions).toEqual([ids.owner]);
    expect((c2.props as unknown as ReplyProps).author).toEqual({ kind: "user", id: ids.part, name: "part" });
    // a comment on a place becomes a note there
    expect(c3).toMatchObject({ x: 900, y: 700, reply: { root: "C3", attached: false } });
    expect(c3.reply!.to).toBeUndefined();
  });

  it("lets the writers watch the widget, and points notifications at the reply", async () => {
    const watches = await t.server.db.query<{ user_id: string }>("SELECT user_id FROM widget_watches WHERE board_id = $1 AND widget_id = 'S' ORDER BY user_id", [boardId]);
    expect(watches.map((r) => r.user_id).sort()).toEqual([ids.owner, ids.part].sort());
    const n = (await owner.req("GET", "/api/notifications")).json.notifications[0];
    expect(n).toMatchObject({ kind: "sticky_mention", threadId: "S", itemId: "C2" });
  });

  it("shows them to members only, and they work as replies", async () => {
    // members open the members' document; the replies there are known to the server (undo, delete)
    const c = part.connect(`${boardId}:members`);
    await c.synced;
    expect(getWidgetsMap(c.doc).size).toBe(3);
    c.provider.destroy();
    expect((await owner.req("DELETE", `/api/boards/${boardId}/replies/C2`)).status).toBe(200);
    const stranger = new Client(t);
    await stranger.signup("stranger");
    const s = stranger.connect(`${boardId}:members`);
    await new Promise((r) => setTimeout(r, 400));
    expect(s.authFailed()).not.toBe("");
    s.provider.destroy();
  });
});
