import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import sharp from "sharp";
import { unzipSync, zipSync } from "fflate";
import { cloneWidgetMap, createWidgetMap, docFromState, getWidgetsMap, widgetToJSON, type ReplyProps, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

/** M11 (D74〜D79): sticky-note replies, members-only threads, the participant role. */
let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
const part = new Client(null as never); // participant
const part2 = new Client(null as never); // more participants: 10 replies a minute each
const part3 = new Client(null as never);
const viewer = new Client(null as never); // the new viewer: only looks
const visitor = new Client(null as never); // logged in, not a member
const ids: Record<string, string> = {};
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const connect = (c: Client, name = boardId) => {
  const x = c.connect(name);
  open.push(x);
  return x;
};
const base = (by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 160, h: 160, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  text: "案", v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
});
const replyTo = (c: Client, body: Record<string, unknown>, board = boardId) => c.req("POST", `/api/boards/${board}/replies`, body);
const settle = () => new Promise((r) => setTimeout(r, 250));
const png = () => sharp({ create: { width: 30, height: 20, channels: 3, background: "#09c" } }).png().toBuffer();
const form = (buf: Uint8Array, name: string, type: string) => {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(buf)], { type }), name);
  return f;
};
let ownerConn: ReturnType<typeof connect>;
const live = (id: string) => {
  const m = getWidgetsMap(ownerConn.doc).get(id);
  return m ? widgetToJSON(id, m) : undefined;
};

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [editor, "editor"], [part, "part"], [viewer, "viewer"], [visitor, "visitor"], [part2, "part2"], [part3, "part3"]] as const) {
    Object.assign(c, { t });
    ids[n] = (await c.signup(n)).id;
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "M11" })).json.board.id;
  for (const [c, role] of [[editor, "editor"], [part, "participant"], [viewer, "viewer"], [part2, "participant"], [part3, "participant"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
  ownerConn = connect(owner);
  await ownerConn.synced;
  const ws = getWidgetsMap(ownerConn.doc);
  ws.set("S", createWidgetMap(base(ids.owner!, { x: 0, y: 0 })));
  ws.set("A", createWidgetMap(base(ids.owner!, { type: "connector", text: undefined, props: { from: { x: 0, y: 0 }, to: { x: 10, y: 10 }, color: "#000000", width: 2 } })));
  await settle();
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("roles (D79)", () => {
  it("participants take part; the new viewer only looks", async () => {
    expect((await part.req("GET", `/api/boards/${boardId}`)).json.board).toMatchObject({ role: "participant", member: true, replyPolicy: { enabled: true, hideInPublic: false, visitorsAsParticipants: false } });
    expect((await viewer.req("POST", `/api/boards/${boardId}/chat/room`, { body: "やあ" })).status).toBe(403);
    expect((await part.req("POST", `/api/boards/${boardId}/chat/room`, { body: "やあ" })).status).toBe(200);
    expect((await viewer.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: "S", emoji: "👍" })).status).toBe(403);
    expect((await replyTo(viewer, { to: "S", text: "x" })).status).toBe(403);
    const members = (await owner.req("GET", `/api/boards/${boardId}/members`)).json.members.map((m: { role: string }) => m.role).sort();
    expect(members).toEqual(["editor", "owner", "participant", "participant", "participant", "viewer"]);
  });
});

describe("writing replies (D74・D75)", () => {
  let r1 = "";
  it("a participant replies; the server writes the reply widget with its author", async () => {
    const r = await replyTo(part, { to: "S", text: "いいと思う\n二行目", color: "green" });
    expect(r.status).toBe(200);
    r1 = r.json.reply.id;
    await until(() => !!live(r1));
    const w = live(r1)!;
    expect(w).toMatchObject({ type: "reply", reply: { to: "S", root: r1, attached: true }, createdBy: ids.part, w: 200 });
    expect(w.props).toMatchObject({ text: "いいと思う\n二行目", color: "green", author: { kind: "user", id: ids.part, name: "part" }, images: [], mentions: [] });
  });

  it("refuses empty replies, widgets that take none, and too many too fast", async () => {
    expect((await replyTo(part, { to: "S", text: "  " })).status).toBe(400);
    expect((await replyTo(part, { to: "A", text: "x" })).status).toBe(400); // an arrow
    expect((await replyTo(part, { to: "nope", text: "x" })).status).toBe(404);
    expect((await replyTo(new Client(t), { to: "S", text: "x" })).status).toBe(404); // a private board
    let last = 200;
    for (let i = 0; i < 12 && last === 200; i++) last = (await replyTo(editor, { to: "S", text: `連投 ${i}` })).status;
    expect(last).toBe(429);
  });

  it("replies to a reply join its thread; nesting has no limit", async () => {
    let to = r1;
    for (let i = 0; i < 7; i++) {
      const r = await replyTo(owner, { to, text: `深さ ${i + 1}` });
      expect(r.status).toBe(200);
      to = r.json.reply.id;
    }
    await until(() => !!live(to));
    expect(live(to)!.reply).toMatchObject({ root: r1, attached: true });
  });

  it("nobody writes or rewords a reply over a connection", async () => {
    const c = connect(editor);
    await c.synced;
    const ws = getWidgetsMap(c.doc);
    // a new reply in someone else's name
    ws.set("FAKE", createWidgetMap({ ...base(ids.editor!, { type: "reply", text: undefined }), props: { text: "なりすまし", mentions: [], images: [], color: "yellow", author: { kind: "user", id: ids.part, name: "part" } }, reply: { to: "S", root: "FAKE", attached: true } } as Omit<WidgetData, "id">));
    await until(() => c.rejections.length > 0);
    expect(c.rejections[0]).toContain("replies are written by the server");
    c.provider.destroy();
    const c2 = connect(editor);
    await c2.synced;
    const m = getWidgetsMap(c2.doc).get(r1)!;
    m.set("props", { ...(m.get("props") as object), text: "書き換え" });
    await until(() => c2.rejections.length > 0);
    expect(c2.rejections[0]).toContain("written by the server");
    c2.provider.destroy();
  });

  it("editors move, detach, recolour and delete replies like any widget; undo brings one back", async () => {
    await new Promise((r) => setTimeout(r, 2500)); // the penalty of the rejections above
    const c = connect(editor);
    await c.synced;
    const ws = getWidgetsMap(c.doc);
    const m = ws.get(r1)!;
    c.doc.transact(() => {
      m.set("x", 600);
      m.set("reply", { ...(m.get("reply") as object), attached: false });
      m.set("props", { ...(m.get("props") as object), color: "pink" });
      m.set("updatedBy", ids.editor);
    });
    await until(() => live(r1)?.x === 600);
    expect(live(r1)).toMatchObject({ reply: { attached: false }, props: { color: "pink" } });
    // delete, then bring back the same reply (what undo does)
    const copy = cloneWidgetMap(ws.get(r1)!);
    ws.delete(r1);
    await until(() => !live(r1));
    ws.set(r1, copy);
    await until(() => !!live(r1));
    expect(c.rejections).toEqual([]);
    c.provider.destroy();
  });

  it("the author rewords their reply through the server; only they may", async () => {
    expect((await editor.req("PATCH", `/api/boards/${boardId}/replies/${r1}`, { text: "直した" })).status).toBe(403);
    expect((await part.req("PATCH", `/api/boards/${boardId}/replies/${r1}`, { text: "直しました" })).status).toBe(200);
    await until(() => (live(r1)?.props as unknown as ReplyProps).text === "直しました");
    expect((live(r1)!.props as unknown as ReplyProps).editedAt).toBeGreaterThan(0);
    // the author puts it back in the column
    expect((await part.req("PATCH", `/api/boards/${boardId}/replies/${r1}`, { attached: true })).status).toBe(200);
    await until(() => live(r1)?.reply?.attached === true);
  });

  it("deleting a reply with replies leaves a placeholder; deleting the last child removes it", async () => {
    const parent = (await replyTo(part, { to: "S", text: "親" })).json.reply.id;
    const child = (await replyTo(owner, { to: parent, text: "子" })).json.reply.id;
    await until(() => !!live(child));
    expect((await viewer.req("DELETE", `/api/boards/${boardId}/replies/${parent}`)).status).toBe(403);
    expect((await part.req("DELETE", `/api/boards/${boardId}/replies/${parent}`)).status).toBe(200);
    await until(() => (live(parent)?.props as unknown as ReplyProps)?.deleted === true);
    expect((live(parent)!.props as unknown as ReplyProps).text).toBe("");
    expect((await editor.req("DELETE", `/api/boards/${boardId}/replies/${child}`)).status).toBe(200);
    await until(() => !live(child) && !live(parent));
  });

  it("resolves threads: the people in it and editors; a new reply reopens", async () => {
    const root = (await replyTo(part, { to: "S", text: "相談" })).json.reply.id;
    expect((await viewer.req("PUT", `/api/boards/${boardId}/replies/${root}/resolve`)).status).toBe(403);
    expect((await part.req("PUT", `/api/boards/${boardId}/replies/${root}/resolve`)).status).toBe(200);
    await until(() => !!live(root)?.reply?.resolvedAt);
    await replyTo(owner, { to: root, text: "まだある" });
    await until(() => !live(root)?.reply?.resolvedAt);
  });

  it("takes reactions like any widget", async () => {
    expect((await part.req("PUT", `/api/boards/${boardId}/reactions`, { widgetId: r1, emoji: "👍" })).status).toBe(200);
  });

  it("a note placed on the board", async () => {
    const r = await replyTo(part, { text: "ここにメモ", x: 900, y: 40 });
    expect(r.status).toBe(200);
    await until(() => !!live(r.json.reply.id));
    expect(live(r.json.reply.id)).toMatchObject({ x: 900, y: 40, reply: { attached: false } });
  });
});

describe("images and link cards (D76)", () => {
  it("up to 4 images uploaded for the board", async () => {
    const up = await part2.req("POST", `/api/boards/${boardId}/reply-images`, form(await png(), "a.png", "image/png"));
    expect(up.status).toBe(200);
    const hash = up.json.image.hash;
    expect((await viewer.req("POST", `/api/boards/${boardId}/reply-images`, form(await png(), "a.png", "image/png"))).status).toBe(403);
    const r = await replyTo(part2, { to: "S", text: "", images: [hash] });
    expect(r.status).toBe(200);
    await until(() => !!live(r.json.reply.id));
    expect((live(r.json.reply.id)!.props as unknown as ReplyProps).images).toEqual([hash]);
    // an image of another board does not come along
    expect((await replyTo(part2, { to: "S", text: "x", images: ["0".repeat(64)] })).status).toBe(400);
  });

  it("a board URL in the text becomes a board link with its title", async () => {
    const r = await replyTo(part2, { to: "S", text: `こちら http://localhost:3000/b/${boardId}#w=S を見て` });
    await until(() => !!live(r.json.reply.id));
    expect((live(r.json.reply.id)!.props as unknown as ReplyProps).link).toEqual({ url: `/b/${boardId}#w=S`, boardId, widgetId: "S", title: "M11" });
    // or none, when the writer says so
    const r2 = await replyTo(part2, { to: "S", text: `http://localhost:3000/b/${boardId}`, link: null });
    await until(() => !!live(r2.json.reply.id));
    expect((live(r2.json.reply.id)!.props as unknown as ReplyProps).link).toBeUndefined();
  });
});

describe("members-only threads (D78)", () => {
  let secret = "";
  it("go into the members' document, which visitors cannot open", async () => {
    await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "team" });
    const r = await replyTo(part2, { to: "S", text: "内緒の話", scope: "members" });
    expect(r.json.reply).toMatchObject({ scope: "members" });
    secret = r.json.reply.id;
    await settle();
    expect(live(secret)).toBeUndefined(); // not in the board document
    const m = connect(viewer, `${boardId}:members`); // members, viewers included, read it
    await m.synced;
    expect(getWidgetsMap(m.doc).has(secret)).toBe(true);
    const v = connect(visitor, `${boardId}:members`);
    await new Promise((r) => setTimeout(r, 400));
    expect(v.authFailed()).not.toBe("");
    // a visitor (team board) asking for members-only is given a board reply
    expect((await visitor.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("viewer");
  });

  it("replies to a members-only reply stay members-only; visitors cannot answer them", async () => {
    const r = await replyTo(owner, { to: secret, text: "了解" });
    expect(r.json.reply.scope).toBe("members");
    expect((await replyTo(visitor, { to: secret, text: "x" })).status).toBe(403); // guest policy: no replies
  });

  it("visitors take part by the guest policy, or as participants when the board says so", async () => {
    expect((await replyTo(visitor, { to: "S", text: "見てます" })).status).toBe(403);
    await owner.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { visitorsAsParticipants: true } });
    const r = await replyTo(visitor, { to: "S", text: "見てます", scope: "members" });
    expect(r.status).toBe(200);
    expect(r.json.reply.scope).toBe("board"); // not a member: never members-only
    expect((await replyTo(visitor, { to: secret, text: "x" })).status).toBe(404); // cannot see it
  });

  it("the owner can turn replies off", async () => {
    await owner.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { enabled: false } });
    expect((await replyTo(part2, { to: "S", text: "x" })).status).toBe(403);
    await owner.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { enabled: true } });
    expect((await part2.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { enabled: false } })).status).toBe(403);
  });
});

describe("unread (D77)", () => {
  it("counts new replies by others per board, until read", async () => {
    await new Promise((r) => setTimeout(r, 20));
    await editor.req("PUT", `/api/boards/${boardId}/replies/read`);
    expect((await editor.req("GET", "/api/replies/unread")).json.unread[boardId] ?? 0).toBe(0);
    await replyTo(part3, { to: "S", text: "新しい" });
    expect((await editor.req("GET", "/api/replies/unread")).json.unread[boardId]).toBe(1);
    expect((await editor.req("GET", `/api/boards/${boardId}/replies/me`)).json.readAt).not.toBeNull();
  });
});

describe("copies (D74)", () => {
  it("paste with what it answers keeps the author; the server writes the copy", async () => {
    const src = (await replyTo(part3, { to: "S", text: "コピー元" })).json.reply.id;
    await until(() => !!live(src));
    const ws = getWidgetsMap(ownerConn.doc);
    ws.set("S2", createWidgetMap(base(ids.owner!, { x: 2000 })));
    await settle();
    const r = await owner.req("POST", `/api/boards/${boardId}/replies/copy`, { from: boardId, items: [{ source: src, id: "COPY1", to: "S2" }] });
    expect(r.json.replies).toEqual([{ id: "COPY1", scope: "board" }]);
    await until(() => !!live("COPY1"));
    expect(live("COPY1")).toMatchObject({ reply: { to: "S2", root: "COPY1", attached: true }, props: { text: "コピー元", author: { kind: "user", id: ids.part3 } } });
    expect((await part.req("POST", `/api/boards/${boardId}/replies/copy`, { from: boardId, items: [{ source: src, id: "COPY2", to: "S2" }] })).status).toBe(403);
  });

  it("a duplicate takes every reply as imported, members-only ones included", async () => {
    const d = (await owner.req("POST", `/api/boards/${boardId}/duplicate`)).json.board.id;
    const c = connect(owner, d);
    await c.synced;
    const replies = [...getWidgetsMap(c.doc).entries()].map(([k, m]) => widgetToJSON(k, m)).filter((w) => w.type === "reply");
    expect(replies.length).toBeGreaterThan(3);
    expect(replies.every((w) => (w.props as unknown as ReplyProps).author.kind === "imported")).toBe(true);
    expect((replies[0]!.props as unknown as ReplyProps).author.name).toContain("(読み込み)");
    const m = connect(owner, `${d}:members`);
    await m.synced;
    expect(getWidgetsMap(m.doc).size).toBeGreaterThan(0);
    // and they behave as replies there (the server knows them)
    expect((await owner.req("DELETE", `/api/boards/${d}/replies/${replies[0]!.id}`)).status).toBe(200);
  });

  it("export and import carry both documents", async () => {
    const r = await fetch(`${t.http}/api/boards/${boardId}/export`, { headers: { cookie: owner.cookie } });
    const zip = new Uint8Array(await r.arrayBuffer());
    const files = unzipSync(zip);
    expect(Object.keys(files)).toContain("members.yjs");
    const f = form(zipSync(files), "b.hiroba.zip", "application/zip");
    const imp = await editor.req("POST", "/api/boards/import", f);
    expect(imp.status).toBe(200);
    const nb = imp.json.board.id;
    const row = await t.server.db.one<{ n: string }>("SELECT count(*)::text AS n FROM sticky_replies WHERE board_id = $1 AND scope = 'members'", [nb]);
    expect(Number(row!.n)).toBeGreaterThan(0);
  });

  it("templates leave replies out unless asked", async () => {
    await owner.req("PUT", `/api/boards/${boardId}/template`, { shared: true, description: "" });
    const a = (await editor.req("POST", "/api/boards/from-template", { template: boardId })).json.board.id;
    const ca = connect(editor, a);
    await ca.synced;
    expect([...getWidgetsMap(ca.doc).values()].some((m) => m.get("type") === "reply")).toBe(false);
    await owner.req("PUT", `/api/boards/${boardId}/template`, { shared: true, description: "", includeReplies: true });
    const b = (await editor.req("POST", "/api/boards/from-template", { template: boardId })).json.board.id;
    const cb = connect(editor, b);
    await cb.synced;
    expect([...getWidgetsMap(cb.doc).values()].some((m) => m.get("type") === "reply")).toBe(true);
  });
});

describe("public pages and exports (D75)", () => {
  it("show board replies in their column, unless the board hides them", async () => {
    const page = async () => {
      const zip = new Uint8Array(await (await fetch(`${t.http}/api/boards/${boardId}/static`, { headers: { cookie: owner.cookie } })).arrayBuffer());
      return new TextDecoder().decode(unzipSync(zip)["index.html"]);
    };
    const html = await page();
    expect(html).toContain('class="w reply"');
    expect(html).not.toContain("内緒の話"); // members-only never
    await owner.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { hideInPublic: true } });
    expect(await page()).not.toContain('class="w reply"');
    await owner.req("PATCH", `/api/boards/${boardId}`, { replyPolicy: { hideInPublic: false } });
  });
});

describe("moderation and clean-up", () => {
  it("reverting a writer removes their replies", async () => {
    const before = (await t.server.db.one<{ n: string }>("SELECT count(*)::text AS n FROM sticky_replies WHERE board_id = $1 AND author_id = $2 AND deleted_at IS NULL", [boardId, ids.visitor]))!.n;
    expect(Number(before)).toBeGreaterThan(0);
    const r = await owner.req("POST", `/api/boards/${boardId}/revert`, { actorKey: `u:${ids.visitor}` });
    expect(r.json.reverted.replies).toBe(Number(before));
  });

  it("attached replies go 10 minutes after what they answer is deleted; detached ones stay", async () => {
    const ws = getWidgetsMap(ownerConn.doc);
    ws.set("T", createWidgetMap(base(ids.owner!, { x: 5000 })));
    await settle();
    const a = (await replyTo(part3, { to: "T", text: "付いている" })).json.reply.id;
    const d = (await replyTo(part3, { to: "T", text: "外す" })).json.reply.id;
    await part3.req("PATCH", `/api/boards/${boardId}/replies/${d}`, { attached: false, x: 6000, y: 0 });
    await until(() => live(d)?.reply?.attached === false);
    ws.delete("T");
    await settle();
    await t.server.sync.sweepDeleted(0);
    await until(() => !live(a));
    expect(live(d)).toBeDefined();
  });
});

void docFromState;
void Y;
