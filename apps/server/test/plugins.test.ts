import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { checkWidgetSchema, createWidgetMap, getWidgetsMap } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const admin = new Client(null as never);
const user = new Client(null as never);
let userId = "";
const example = new URL("../../../plugins/examples/vote/", import.meta.url);
const zip = (files: Record<string, string>) => {
  const f = new FormData();
  f.append("file", new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))], { type: "application/zip" }), "p.zip");
  return f;
};
const vote = () => ({ "manifest.json": readFileSync(new URL("manifest.json", example), "utf8"), "index.html": readFileSync(new URL("index.html", example), "utf8") });

beforeAll(async () => {
  t = await startServer();
  Object.assign(admin, { t });
  Object.assign(user, { t });
  await admin.signup("admin");
  userId = (await user.signup("user")).id;
});
afterAll(() => t.stop());

describe("plugins", () => {
  it("are installed by admins only, from a zip with manifest.json and index.html", async () => {
    expect((await user.req("POST", "/api/admin/plugins", zip(vote()))).status).toBe(403);
    expect((await admin.req("POST", "/api/admin/plugins", zip({ "index.html": "<p>x" }))).status).toBe(400);
    expect((await admin.req("POST", "/api/admin/plugins", zip({ "manifest.json": '{"id":"Bad Id","name":"x","version":"1.0.0"}', "index.html": "x" }))).status).toBe(400);
    const r = await admin.req("POST", "/api/admin/plugins", zip(vote()));
    expect(r.status).toBe(200);
    expect(r.json.plugin).toMatchObject({ id: "vote", name: "投票", version: "1.0.0", width: 320, height: 260, enabled: true });
    expect((await new Client(t).req("GET", "/api/plugins")).json.plugins.map((p: { id: string }) => p.id)).toEqual(["vote"]);
  });

  it("serves the page sandboxed, with no network and only framable by this site", async () => {
    const r = await fetch(`${t.http}/plugins/vote/1.0.0/index.html`);
    expect(r.status).toBe(200);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^sandbox allow-scripts;/);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toMatch(/connect-src (?!'none')/);
    expect(await r.text()).toContain("hiroba-plugin/1");
  });

  it("upgrades in place, and can be disabled", async () => {
    const v2 = vote();
    v2["manifest.json"] = v2["manifest.json"].replace('"1.0.0"', '"1.1.0"');
    expect((await admin.req("POST", "/api/admin/plugins", zip(v2))).json.plugin.version).toBe("1.1.0");
    await admin.req("PATCH", "/api/admin/plugins/vote", { enabled: false });
    expect((await user.req("GET", "/api/plugins")).json.plugins).toEqual([]);
    expect((await fetch(`${t.http}/plugins/vote/1.1.0/index.html`)).status).toBe(404);
    await admin.req("PATCH", "/api/admin/plugins/vote", { enabled: true });
  });

  it("keeps plugin data small and JSON, like any other edit", async () => {
    const base = { type: "plugin", x: 0, y: 0, w: 320, h: 260, rotation: 0, z: "a0", locked: false, style: {}, v: 1, createdBy: userId, createdAt: 1, updatedBy: userId, updatedAt: 1 };
    expect(checkWidgetSchema({ id: "p", ...base, props: { pluginId: "vote", data: { options: [{ label: "A", votes: 1 }] } } })).toBeNull();
    expect(checkWidgetSchema({ id: "p", ...base, props: { pluginId: "../etc", data: {} } })).toMatch(/schema/);
    expect(checkWidgetSchema({ id: "p", ...base, props: { pluginId: "vote", data: { big: "x".repeat(40_000) } } })).toMatch(/too large/);

    const boardId = (await user.req("POST", "/api/boards", { title: "投票" })).json.board.id;
    const c = user.connect(boardId);
    await c.synced;
    getWidgetsMap(c.doc).set("ok", createWidgetMap({ ...base, type: "plugin", props: { pluginId: "vote", data: { options: [] } } } as never));
    await until(() => c.providerInner.unsyncedChanges === 0);
    expect(c.rejections).toEqual([]);
    getWidgetsMap(c.doc).set("big", createWidgetMap({ ...base, type: "plugin", props: { pluginId: "vote", data: { big: "x".repeat(40_000) } } } as never));
    await until(() => c.rejections.length > 0);
    c.provider.destroy();
  });

  it("can be removed", async () => {
    await admin.req("DELETE", "/api/admin/plugins/vote");
    expect((await admin.req("GET", "/api/admin/plugins")).json.plugins).toEqual([]);
  });
});
