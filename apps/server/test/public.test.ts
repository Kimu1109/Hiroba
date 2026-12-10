import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const admin = new Client(null as never);
const member = new Client(null as never);
let ownerId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const w = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  v: 1, createdBy: ownerId, createdAt: 1, updatedBy: ownerId, updatedAt: 1, ...over,
});

beforeAll(async () => {
  const dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await writeFile(join(dist, "index.html"), '<!doctype html><html><head><title>Hiroba</title></head><body><div id="root"></div></body></html>');
  t = await startServer({ webDist: dist, publicUrl: "https://hiroba.example" });
  Object.assign(admin, { t });
  Object.assign(member, { t });
  ownerId = (await admin.signup("admin")).id; // first user = admin, owns the board
  await member.signup("member");
  boardId = (await admin.req("POST", "/api/boards", { title: `<script>alert("x")</script> 公開ボード` })).json.board.id;
  const c = admin.connect(boardId);
  open.push(c);
  await c.synced;
  const ws = getWidgetsMap(c.doc);
  ws.set("f", createWidgetMap(w({ type: "frame", w: 1000, h: 800, props: { title: "ようこそ", showInToc: true } })));
  ws.set("s", createWidgetMap(w({ x: 10, y: 10, text: 'みんなの広場です <img src=x onerror="alert(1)">' })));
  ws.set("i", createWidgetMap(w({ type: "image", x: 200, y: 10, props: { src: `/assets/${"b".repeat(64)}`, alt: "写真" } })));
  await until(() => !!t.server.sync.hocuspocus.documents.get(boardId) && getWidgetsMap(t.server.sync.hocuspocus.documents.get(boardId)!).size === 3);
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

const page = async (path: string) => {
  const r = await fetch(t.http + path);
  return { status: r.status, html: await r.text(), robots: r.headers.get("x-robots-tag") };
};

describe("public pages", () => {
  it("requires a slug, validates it and keeps it unique", async () => {
    expect((await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view" })).status).toBe(400);
    expect((await admin.req("PATCH", `/api/boards/${boardId}`, { slug: "Bad Slug!" })).status).toBe(400);
    const r = await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view", slug: "Hiroba-Top" });
    expect(r.status).toBe(200);
    expect(r.json.board).toMatchObject({ visibility: "public-view", slug: "hiroba-top" });
    const other = (await admin.req("POST", "/api/boards", { title: "other" })).json.board.id;
    expect((await admin.req("PATCH", `/api/boards/${other}`, { slug: "hiroba-top" })).status).toBe(409);
    expect((await member.req("PATCH", `/api/boards/${boardId}`, { slug: "mine" })).status).toBe(403);
  });

  it("serves the board to anyone through the public API", async () => {
    const r = await new Client(t).req("GET", "/api/public/hiroba-top");
    expect(r.status).toBe(200);
    expect(r.json.board).toMatchObject({ id: boardId, role: "viewer" });
  });

  it("renders title, description, link preview and text into the HTML, escaped", async () => {
    const { status, html, robots } = await page("/s/hiroba-top");
    expect(status).toBe(200);
    expect(robots).toBeNull();
    expect(html).toContain("<title>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; 公開ボード</title>");
    expect(html).toContain('<meta property="og:url" content="https://hiroba.example/s/hiroba-top">');
    expect(html).toContain(`<meta property="og:image" content="https://hiroba.example/assets/${"b".repeat(64)}/1024">`);
    expect(html).toMatch(/<meta name="description" content="ようこそ みんなの広場です &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; 写真">/);
    expect(html).toContain("<h2>ようこそ</h2>");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('<img src=x');
  });

  it("does not render boards that are not public, and marks app screens noindex", async () => {
    await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "link" });
    const s = await page("/s/hiroba-top");
    expect(s.html).not.toContain("ようこそ");
    expect(s.robots).toBe("noindex");
    expect((await new Client(t).req("GET", "/api/public/hiroba-top")).status).toBe(404);
    expect((await page(`/b/${boardId}`)).robots).toBe("noindex");
    await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view" });
  });

  it("lets the admin put a public board on the top page", async () => {
    expect((await member.req("PUT", "/api/admin/settings", { topBoardId: boardId })).status).toBe(403);
    const priv = (await admin.req("POST", "/api/boards", { title: "private" })).json.board.id;
    expect((await admin.req("PUT", "/api/admin/settings", { topBoardId: priv })).status).toBe(400);
    expect((await admin.req("PUT", "/api/admin/settings", { topBoardId: boardId })).status).toBe(200);
    expect((await new Client(t).req("GET", "/api/me")).json.config.topBoardSlug).toBe("hiroba-top");
    const top = await page("/");
    expect(top.html).toContain("<h2>ようこそ</h2>");
    expect(top.html).toContain('<link rel="canonical" href="https://hiroba.example/">');
    // making the board private again takes it off the top page
    await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "private" });
    expect((await new Client(t).req("GET", "/api/me")).json.config.topBoardSlug).toBeNull();
    expect((await page("/")).html).not.toContain("ようこそ");
  });
});
