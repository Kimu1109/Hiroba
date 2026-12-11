/** Serving under a path behind a reverse proxy (PUBLIC_URL=https://example.example/hiroba, D52). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basePathOf, stripBase } from "../src/base.ts";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
/** a browser at https://example.example/hiroba/...: every path carries the base */
let viaBase: TestServer;
const owner = new Client(null as never);
const INDEX =
  '<!doctype html><html><head><title>Hiroba</title><script type="module" crossorigin src="./static/app.js"></script>' +
  '<link rel="stylesheet" crossorigin href="./static/app.css"></head><body><div id="root"></div></body></html>';

beforeAll(async () => {
  const dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await writeFile(join(dist, "index.html"), INDEX);
  await mkdir(join(dist, "static"));
  await writeFile(join(dist, "static", "app.js"), "console.log('hi')");
  t = await startServer({ webDist: dist, publicUrl: "https://example.example/hiroba" });
  viaBase = { ...t, http: `${t.http}/hiroba`, ws: t.ws.replace(/\/sync$/, "/hiroba/sync") };
  Object.assign(owner, { t: viaBase });
  await owner.signup("owner");
});
afterAll(() => t.stop());

describe("the base path", () => {
  it("comes from PUBLIC_URL and only allows plain path segments", () => {
    expect(basePathOf("https://example.example")).toBe("");
    expect(basePathOf("https://example.example/")).toBe("");
    expect(basePathOf("https://example.example/hiroba/")).toBe("/hiroba");
    expect(basePathOf("https://example.example/apps/hiroba")).toBe("/apps/hiroba");
    expect(() => basePathOf("https://example.example/a%20b")).toThrow();
    expect(stripBase("/hiroba/api/me?x=1", "/hiroba")).toBe("/api/me?x=1");
    expect(stripBase("/hiroba", "/hiroba")).toBe("/");
    expect(stripBase("/hiroba?next=1", "/hiroba")).toBe("/?next=1");
    expect(stripBase("/hirobax/api/me", "/hiroba")).toBe("/hirobax/api/me");
    expect(stripBase("/api/me", "/hiroba")).toBe("/api/me");
  });

  it("serves the app with its files and links under the path", async () => {
    for (const path of ["/hiroba", "/hiroba/", "/hiroba/boards", "/hiroba/b/abc"]) {
      const r = await fetch(t.http + path);
      expect(r.status, path).toBe(200);
      const html = await r.text();
      expect(html).toContain('<meta name="hiroba-base" content="/hiroba">');
      expect(html).toContain('src="/hiroba/static/app.js"');
      expect(html).toContain('href="/hiroba/static/app.css"');
      expect(html).not.toContain('"./static/');
    }
    const js = await fetch(`${t.http}/hiroba/static/app.js`);
    expect(js.status).toBe(200);
    expect(await js.text()).toContain("hi");
    expect((await fetch(`${t.http}/hiroba/static/missing.js`)).status).toBe(404);
  });

  it("scopes cookies to the path and points images there", async () => {
    const c = new Client(viaBase);
    const r = await c.req("POST", "/api/auth/signup", { email: "c@example.com", password: "correct horse battery", displayName: "c" });
    expect(r.headers.get("set-cookie")).toMatch(/Path=\/hiroba(;|$)/);
    expect((await c.req("GET", "/api/me")).json.config.assetsUrl).toBe("/hiroba");
    const g = await new Client(viaBase).req("POST", "/api/guest", { displayName: "ゲスト" });
    if (g.status === 200) expect(g.headers.get("set-cookie")).toMatch(/Path=\/hiroba(;|$)/);
  });

  it("also answers a proxy that strips the path, and the health check without it", async () => {
    const stripped = new Client(t);
    stripped.cookie = owner.cookie;
    expect((await stripped.req("GET", "/api/me")).json.user?.displayName).toBe("owner");
    expect((await fetch(`${t.http}/healthz`)).status).toBe(200);
    expect((await fetch(`${t.http}/hiroba/healthz`)).status).toBe(200);
  });

  it("builds invite and public page URLs with the path", async () => {
    const board = (await owner.req("POST", "/api/boards", { title: "広場" })).json.board;
    const inv = await owner.req("POST", `/api/boards/${board.id}/invites`, { role: "editor" });
    expect(inv.json.invite.url).toMatch(/^https:\/\/example\.example\/hiroba\/invite\//);
    await owner.req("PATCH", `/api/boards/${board.id}`, { visibility: "public-view", slug: "hiroba-top" });
    const html = await (await fetch(`${t.http}/hiroba/s/hiroba-top`)).text();
    expect(html).toContain('<link rel="canonical" href="https://example.example/hiroba/s/hiroba-top">');
    expect(html).toContain('src="/hiroba/static/app.js"');
  });

  it("syncs boards over the WebSocket under the path", async () => {
    const board = (await owner.req("POST", "/api/boards", { title: "同期" })).json.board;
    const c = owner.connect(board.id);
    try {
      await c.synced;
      expect(c.authFailed()).toBe("");
    } finally {
      c.provider.destroy();
    }
  });
});
