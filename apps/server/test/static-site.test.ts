import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import * as Y from "yjs";
import { strFromU8, unzipSync } from "fflate";
import { applyTemplate, createWidgetMap, getWidgetsMap, renderStaticSite, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

const base = { rotation: 0, locked: false, style: {}, props: {}, v: 1, createdBy: "u", createdAt: 1, updatedBy: "u", updatedAt: 1, z: "a0" };
const put = (doc: Y.Doc, id: string, w: Partial<WidgetData> & { type: WidgetData["type"] }) =>
  getWidgetsMap(doc).set(id, createWidgetMap({ ...base, x: 0, y: 0, w: 100, h: 100, ...w } as Omit<WidgetData, "id">));

describe("static site rendering", () => {
  it("escapes everything that came from the board", () => {
    const doc = new Y.Doc();
    put(doc, "f", { type: "frame", x: 0, y: 0, w: 1000, h: 600, props: { title: "<img src=x onerror=alert(1)>", showInToc: true } });
    put(doc, "s", { type: "sticky", x: 10, y: 10, text: "</div><script>alert(1)</script>", style: { fill: "red;}</style><script>alert(2)</script>" } });
    put(doc, "b", { type: "button", x: 200, y: 10, w: 160, h: 48, props: { label: '"><b>x', action: { kind: "openUrl", url: "javascript:alert(3)" } } });
    const { html } = renderStaticSite(doc, { title: "<title>t</title>", imagePath: () => null });
    expect(html).not.toMatch(/<script>alert/);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&lt;/div&gt;&lt;script&gt;");
    expect(html).toContain("background:#fde68a"); // the hostile colour was replaced by the default
    expect(html.match(/<script>/g)).toHaveLength(1); // only our own fit script
  });

  it("turns frames into sections in order, jump buttons into anchors, and lists images", () => {
    const doc = new Y.Doc();
    applyTemplate(doc, "event", "u");
    put(doc, "img", { type: "image", x: 100, y: 120, w: 50, h: 50, props: { src: `/assets/${"a".repeat(64)}`, alt: "写真" } });
    const { html, images } = renderStaticSite(doc, { title: "イベント", imagePath: (s) => `images/${s.slice(8)}.webp` });
    const titles = [...html.matchAll(/<section id="s-[^"]+"><h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(titles).toEqual(["トップ", "詳細", "日程", "質問"]);
    // "詳細を見る" jumps to the 詳細 section
    const about = /<section id="(s-[^"]+)"><h2>詳細<\/h2>/.exec(html)![1];
    expect(html).toMatch(new RegExp(`<a class="w btn"[^>]*href="#${about}"[^>]*>詳細を見る</a>`));
    expect(images).toEqual([`/assets/${"a".repeat(64)}`]);
    expect(html).toContain(`src="images/${"a".repeat(64)}.webp"`);
    expect(html).toContain("<h1>イベント名</h1>"); // rich text kept its headings
    expect(html).toContain('<nav class="toc">');
  });
  it("lays out the whole board to pan and zoom, with jumps that move the view", () => {
    const doc = new Y.Doc();
    applyTemplate(doc, "event", "u");
    put(doc, "s", { type: "sticky", x: 5000, y: 3000, text: "</script><script>alert(1)</script>" });
    put(doc, "jp", { type: "button", x: 40, y: 3000, w: 160, h: 48, props: { label: "地点へ", action: { kind: "jumpToPoint", x: 1200, y: 900, zoom: 2 } } });
    const { html } = renderStaticSite(doc, { title: "イベント", imagePath: () => null, layout: "canvas" });
    // one stage with every widget at its board position (no sections)
    expect(html).not.toContain("<section");
    expect(html).toMatch(/<div id="stage" data-w="\d+" data-h="\d+" data-ox="-?\d+" data-oy="-?\d+"/);
    expect(html).toContain("<h1>イベント名</h1>");
    // frames are listed for jumping, jump buttons become view jumps
    const frames = [...html.matchAll(/<option value="([^"]+)">([^<]*)<\/option>/g)].map((m) => m[2]);
    expect(frames).toEqual(["トップ", "詳細", "日程", "質問"]);
    expect(html).toMatch(/<a class="w btn"[^>]*href="#w=[^"]+"[^>]*>詳細を見る<\/a>/);
    expect(html).toContain('href="#x=1200&amp;y=900&amp;z=2"');
    // the jump targets travel as JSON that cannot end the script element
    const json = /<script type="application\/json" id="targets">([^<]*)<\/script>/.exec(html)![1]!;
    expect(Object.keys(JSON.parse(json).r).length).toBeGreaterThanOrEqual(4);
    expect(html).not.toMatch(/<script>alert/);
    expect(html.match(/<script>/g)).toHaveLength(1); // only the pan/zoom script
  });
});

describe("GET /api/boards/:id/static", () => {
  let t: TestServer;
  const owner = new Client(null as never);
  const viewer = new Client(null as never);
  let ownerId = "";
  let boardId = "";

  beforeAll(async () => {
    t = await startServer();
    Object.assign(owner, { t });
    Object.assign(viewer, { t });
    ownerId = (await owner.signup("owner")).id;
    await viewer.signup("viewer");
    boardId = (await owner.req("POST", "/api/boards", { title: "静的" })).json.board.id;
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
    await viewer.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
    const png = await sharp({ create: { width: 30, height: 30, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const f = new FormData();
    f.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
    const src = (await owner.req("POST", `/api/assets?board=${boardId}`, f)).json.asset.src;
    const c = owner.connect(boardId);
    await c.synced;
    const b = { ...base, createdBy: ownerId, updatedBy: ownerId };
    getWidgetsMap(c.doc).set("s", createWidgetMap({ ...b, type: "sticky", x: 0, y: 0, w: 100, h: 100, text: "公開前" }));
    getWidgetsMap(c.doc).set("i", createWidgetMap({ ...b, type: "image", x: 200, y: 0, w: 30, h: 30, z: "a1", props: { src, alt: "" } }));
    getWidgetsMap(c.doc).set("cal", createWidgetMap({ ...b, type: "calendar", x: 0, y: 200, w: 300, h: 300, z: "a2", props: { title: "予定", view: "month" } }));
    await until(() => c.providerInner.unsyncedChanges === 0);
    c.provider.destroy();
    await owner.req("POST", `/api/boards/${boardId}/calendars/cal/events`, { title: "説明会", startsAt: new Date(Date.now() + 86400_000).toISOString(), endsAt: new Date(Date.now() + 90000_000).toISOString() });
  });
  afterAll(() => t.stop());

  const get = async (c: Client) => {
    const r = await fetch(`${t.http}/api/boards/${boardId}/static`, { headers: { cookie: c.cookie } });
    return { status: r.status, files: r.status === 200 ? unzipSync(new Uint8Array(await r.arrayBuffer())) : {} };
  };

  it("is for editors and the owner", async () => {
    expect((await get(viewer)).status).toBe(403);
  });

  it("zips the page, its images and upcoming events", async () => {
    const { files } = await get(owner);
    const html = strFromU8(files["index.html"]!);
    expect(html).toContain("<title>静的</title>");
    expect(html).toContain("公開前");
    expect(html).toContain("説明会");
    const imgs = Object.keys(files).filter((n) => n.startsWith("images/"));
    expect(imgs).toHaveLength(1);
    expect(html).toContain(`src="${imgs[0]}"`);
    expect((await sharp(Buffer.from(files[imgs[0]!]!)).metadata()).format).toBe("webp");
  });

  it("exports the whole board to pan and zoom when asked", async () => {
    const r = await fetch(`${t.http}/api/boards/${boardId}/static?layout=canvas`, { headers: { cookie: owner.cookie } });
    expect(r.headers.get("content-disposition")).toContain("-canvas.zip");
    const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
    const html = strFromU8(files["index.html"]!);
    expect(html).toContain('<div id="stage"');
    expect(html).toContain("説明会");
    expect(Object.keys(files).filter((n) => n.startsWith("images/"))).toHaveLength(1);
    expect((await fetch(`${t.http}/api/boards/${boardId}/static?layout=poster`, { headers: { cookie: owner.cookie } })).status).toBe(400);
  });

  it("exports the published version of a board in draft mode", async () => {
    await owner.req("PUT", `/api/boards/${boardId}/publish-mode`, { mode: "draft" });
    const c = owner.connect(boardId);
    await c.synced;
    getWidgetsMap(c.doc).get("s")!.get("text") as Y.Text;
    (getWidgetsMap(c.doc).get("s")!.get("text") as Y.Text).insert(0, "未公開の変更 ");
    await until(() => c.providerInner.unsyncedChanges === 0);
    c.provider.destroy();
    const html = strFromU8((await get(owner)).files["index.html"]!);
    expect(html).toContain("公開前");
    expect(html).not.toContain("未公開の変更");
  });
});
