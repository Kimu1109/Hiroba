/** Site branding (M8, D62). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const admin = new Client(null as never);
const user = new Client(null as never);

beforeAll(async () => {
  const dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await writeFile(join(dist, "index.html"), '<!doctype html><html><head><title>Hiroba</title></head><body><div id="root"></div></body></html>');
  t = await startServer({ webDist: dist, publicUrl: "https://hiroba.example" });
  Object.assign(admin, { t });
  Object.assign(user, { t });
  await admin.signup("admin");
  await user.signup("user");
});
afterAll(() => t.stop());

const png = (color: string) => sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer();
const upload = async (c: Client, buf: Buffer) => {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(buf)], { type: "image/png" }), "x.png");
  return c.req("POST", "/api/admin/branding/image", f);
};

describe("site branding", () => {
  it("starts empty and is shown to everyone, logged in or not", async () => {
    const r = await new Client(t).req("GET", "/api/branding");
    expect(r.json.branding).toEqual({ siteName: "", logo: null, favicon: null, accent: null, header: { text: "", links: [] }, footer: { text: "", links: [] } });
    expect((await new Client(t).req("GET", "/api/me")).json.config.branding.siteName).toBe("");
  });

  it("is changed by admins only, with checked values", async () => {
    expect((await user.req("PUT", "/api/admin/branding", { siteName: "x" })).status).toBe(403);
    expect((await admin.req("PUT", "/api/admin/branding", { accent: "#ff0000" })).status).toBe(400);
    expect((await admin.req("PUT", "/api/admin/branding", { logo: "javascript:alert(1)" })).status).toBe(400);
    expect((await admin.req("PUT", "/api/admin/branding", { footer: { text: "", links: [{ label: "x", url: "javascript:alert(1)" }] } })).status).toBe(400);
    expect((await user.req("POST", "/api/admin/branding/image", new FormData())).status).toBe(403);
    const logo = await upload(admin, await png("#2563eb"));
    const icon = await upload(admin, await png("#dc2626"));
    expect(logo.json.src).toMatch(/^\/assets\/[0-9a-f]{64}$/);
    const r = await admin.req("PUT", "/api/admin/branding", {
      siteName: "まちの<広場>",
      logo: logo.json.src,
      favicon: icon.json.src,
      accent: "green",
      header: { text: "地域の掲示板です", links: [{ label: "使い方", url: "/s/howto" }] },
      footer: { text: "運営: まちづくり会", links: [{ label: "お問い合わせ", url: "https://example.org/contact" }] },
    });
    expect(r.status).toBe(200);
    // other fields stay when one changes
    await admin.req("PUT", "/api/admin/branding", { accent: "purple" });
    expect((await new Client(t).req("GET", "/api/branding")).json.branding).toMatchObject({ siteName: "まちの<広場>", accent: "purple", logo: logo.json.src });
  });

  it("names the site and sets the favicon in every page", async () => {
    const html = await (await fetch(`${t.http}/boards`)).text();
    expect(html).toContain("<title>まちの&#60;広場&#62;</title>");
    expect(html).toMatch(/<link rel="icon" href="\/assets\/[0-9a-f]{64}\/256">/);
  });

  it("shows on public pages, whose preview image the owner may choose", async () => {
    const boardId = (await admin.req("POST", "/api/boards", { title: "お知らせ" })).json.board.id;
    const f = new FormData();
    f.append("file", new Blob([new Uint8Array(await png("#16a34a"))], { type: "image/png" }), "a.png");
    const a = (await admin.req("POST", `/api/assets?board=${boardId}`, f)).json.asset.src;
    const g = new FormData();
    g.append("file", new Blob([new Uint8Array(await png("#ca8a04"))], { type: "image/png" }), "b.png");
    const b = (await admin.req("POST", `/api/assets?board=${boardId}`, g)).json.asset.src;
    const c = admin.connect(boardId);
    await c.synced;
    const meId = (await admin.req("GET", "/api/me")).json.user.id;
    const img = (src: string, x: number) =>
      createWidgetMap({ type: "image", x, y: 0, w: 64, h: 64, rotation: 0, z: "a0", locked: false, style: {}, props: { src, alt: "" }, v: 1, createdBy: meId, createdAt: 1, updatedBy: meId, updatedAt: 1 } as Omit<WidgetData, "id">);
    getWidgetsMap(c.doc).set("i1", img(a, 0));
    getWidgetsMap(c.doc).set("i2", img(b, 100));
    getMetaMap(c.doc).set("ogImage", b);
    await until(() => c.providerInner.unsyncedChanges === 0);
    c.provider.destroy();
    await admin.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view", slug: "news" });
    const html = await (await fetch(`${t.http}/s/news`)).text();
    expect(html).toContain('<meta property="og:site_name" content="まちの&lt;広場&gt;">');
    expect(html).toContain(`<meta property="og:image" content="https://hiroba.example${b}/1024">`);
    expect(html).toContain('<header>地域の掲示板です <a href="/s/howto">使い方</a></header>');
    expect(html).toContain('<a href="https://example.org/contact">お問い合わせ</a>');
  });
});
