/** Links between boards (M7, D53). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { strFromU8, unzipSync } from "fflate";
import { boardLinksOf, createWidgetMap, getWidgetsMap, parseBoardUrl, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const other = new Client(null as never);
const open: { provider: { destroy(): void } }[] = [];
let ownerId = "";
const w = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  v: 1, createdBy: ownerId, createdAt: 1, updatedBy: ownerId, updatedAt: 1, ...over,
});
const newBoard = async (c: Client, title: string) => (await c.req("POST", "/api/boards", { title })).json.board.id as string;
const serverWidgets = (id: string) => getWidgetsMap(t.server.sync.hocuspocus.documents.get(id)!);

let home = "";
let about = "";
let secret = "";

beforeAll(async () => {
  t = await startServer();
  Object.assign(owner, { t });
  Object.assign(other, { t });
  ownerId = (await owner.signup("owner")).id;
  await other.signup("other");
  home = await newBoard(owner, "ホーム");
  about = await newBoard(owner, "紹介");
  secret = await newBoard(owner, "非公開メモ");
  // 紹介 has two frames; it becomes a public page
  const ca = owner.connect(about);
  open.push(ca);
  await ca.synced;
  getWidgetsMap(ca.doc).set("f2", createWidgetMap(w({ type: "frame", x: 0, y: 1000, w: 800, h: 600, props: { title: "アクセス", showInToc: true } })));
  getWidgetsMap(ca.doc).set("f1", createWidgetMap(w({ type: "frame", x: 0, y: 0, w: 800, h: 600, props: { title: "はじめに", showInToc: true } })));
  await until(() => serverWidgets(about).size === 2);
  await owner.req("PATCH", `/api/boards/${about}`, { visibility: "public-view", slug: "about" });
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("board links", () => {
  it("are buttons that open another board (at one of its frames)", async () => {
    const c = owner.connect(home);
    open.push(c);
    await c.synced;
    const ws = getWidgetsMap(c.doc);
    ws.set("b1", createWidgetMap(w({ type: "button", w: 160, h: 48, props: { label: "アクセス", action: { kind: "openBoard", boardId: about, widgetId: "f2" } } })));
    ws.set("b2", createWidgetMap(w({ type: "button", x: 200, w: 160, h: 48, props: { label: "メモ", action: { kind: "openBoard", boardId: secret } } })));
    await until(() => serverWidgets(home).has("b2"));
    expect(boardLinksOf(t.server.sync.hocuspocus.documents.get(home)!).sort()).toEqual([about, secret].sort());
    // the server refuses a malformed board id
    const bad = owner.connect(home);
    open.push(bad);
    await bad.synced;
    getWidgetsMap(bad.doc).set("bad", createWidgetMap(w({ type: "button", x: 400, w: 160, h: 48, props: { label: "x", action: { kind: "openBoard", boardId: "../../etc" } } })));
    await until(() => bad.rejections.length > 0);
    expect(serverWidgets(home).has("bad")).toBe(false);
  });

  it("tell each person where a linked board opens for them, and nothing about boards they cannot open", async () => {
    const mine = await owner.req("GET", `/api/board-links?ids=${about},${secret},nope`);
    expect(mine.json.links[about]).toEqual({ title: "紹介", path: `/b/${about}`, public: true });
    expect(mine.json.links[secret]).toEqual({ title: "非公開メモ", path: `/b/${secret}`, public: false });
    expect(mine.json.links.nope).toBeNull();
    // a visitor goes to the public page, and learns nothing about the private board
    const theirs = await other.req("GET", `/api/board-links?ids=${about},${secret}`);
    expect(theirs.json.links[about]).toEqual({ title: "紹介", path: "/s/about", public: true });
    expect(theirs.json.links[secret]).toBeNull();
    const anon = await new Client(t).req("GET", `/api/board-links?ids=${about},${secret}`);
    expect(anon.json.links).toEqual({ [about]: { title: "紹介", path: "/s/about", public: true }, [secret]: null });
  });

  it("list a board's frames in order for picking a target", async () => {
    const r = await other.req("GET", `/api/boards/${about}/frames`);
    expect(r.status).toBe(200);
    expect(r.json.frames).toEqual([
      { id: "f1", title: "はじめに" },
      { id: "f2", title: "アクセス" },
    ]);
    expect((await other.req("GET", `/api/boards/${secret}/frames`)).status).toBe(404);
  });

  it("show which boards link here, only those you can open", async () => {
    await t.server.sync.storeAll();
    const mine = await owner.req("GET", `/api/boards/${about}/backlinks`);
    expect(mine.json.boards).toEqual([{ id: home, title: "ホーム", path: `/b/${home}`, public: false }]);
    // "ホーム" is private: a visitor of the public page does not see it
    expect((await other.req("GET", `/api/boards/${about}/backlinks`)).json.boards).toEqual([]);
    await owner.req("PATCH", `/api/boards/${home}`, { visibility: "link" });
    expect((await other.req("GET", `/api/boards/${about}/backlinks`)).json.boards).toEqual([{ id: home, title: "ホーム", path: `/b/${home}`, public: false }]);
    await owner.req("PATCH", `/api/boards/${home}`, { visibility: "private" });
    // unrelated boards cannot be asked about
    expect((await other.req("GET", `/api/boards/${secret}/backlinks`)).status).toBe(404);
  });

  it("break when the target is deleted", async () => {
    const gone = await newBoard(owner, "消えるボード");
    await owner.req("DELETE", `/api/boards/${gone}`);
    expect((await owner.req("GET", `/api/board-links?ids=${gone}`)).json.links[gone]).toBeNull();
  });

  it("are read from boards that were never opened since (older boards, imports)", async () => {
    const doc = new Y.Doc();
    getWidgetsMap(doc).set("b", createWidgetMap(w({ type: "button", w: 160, h: 48, props: { label: "→", action: { kind: "openBoard", boardId: about } } })));
    const old = await newBoard(owner, "古いボード");
    await t.server.db.query("INSERT INTO board_docs (board_id, state) VALUES ($1, $2)", [old, Buffer.from(Y.encodeStateAsUpdate(doc))]);
    await t.server.db.query("UPDATE boards SET links_indexed = false WHERE id = $1", [old]);
    await t.server.sync.indexPendingLinks();
    const ids = (await owner.req("GET", `/api/boards/${about}/backlinks`)).json.boards.map((b: { id: string }) => b.id);
    expect(ids).toContain(old);
  });

  it("point to public pages in a static site, and are left out otherwise", async () => {
    const r = await fetch(`${t.http}/api/boards/${home}/static`, { headers: { cookie: owner.cookie } });
    const html = strFromU8(unzipSync(new Uint8Array(await r.arrayBuffer()))["index.html"]!);
    expect(html).toMatch(new RegExp(`<a class="w btn"[^>]*href="http://localhost:3000/s/about#w=f2"[^>]*>アクセス</a>`));
    expect(html).toMatch(/<a class="w btn"[^>]*href="#"[^>]*>メモ<\/a>/);
  });

  it("can be pasted as URLs", () => {
    expect(parseBoardUrl("https://example.com/hiroba/b/abc123#w=f2", "/hiroba")).toEqual({ boardId: "abc123", widgetId: "f2" });
    expect(parseBoardUrl("/b/abc123")).toEqual({ boardId: "abc123", widgetId: undefined });
    expect(parseBoardUrl("https://example.com/s/About#x=1&w=f1")).toEqual({ slug: "about", widgetId: "f1" });
    expect(parseBoardUrl("https://example.com/boards")).toBeNull();
  });
});
