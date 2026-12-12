/** Template distribution (M7, D54): template files, catalogs, URLs. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
let site: Server;
let base = "";
const admin = new Client(null as never);
const user = new Client(null as never);
const files: Record<string, Uint8Array | string> = {};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
let source = "";
let v1: Uint8Array;

const withVersion = (zip: Uint8Array, version: string, over: Record<string, unknown> = {}) => {
  const e = unzipSync(zip);
  const m = JSON.parse(strFromU8(e["manifest.json"]!));
  e["manifest.json"] = strToU8(JSON.stringify({ ...m, template: { ...m.template, version, ...over } }));
  return zipSync(e);
};
const download = async (c: Client, id: string) => {
  const r = await fetch(`${t.http}/api/boards/${id}/template-file`, { headers: { cookie: c.cookie } });
  return { status: r.status, sha: r.headers.get("x-template-sha256"), body: r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : new Uint8Array() };
};

beforeAll(async () => {
  site = createServer((req, res) => {
    const f = files[req.url!];
    if (f === undefined) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": typeof f === "string" ? "application/json" : "application/zip" }).end(f);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  t = await startServer({ allowPrivateFetch: true });
  Object.assign(admin, { t });
  Object.assign(user, { t });
  const adminId = (await admin.signup("admin")).id;
  await user.signup("user");

  // a board with a frame, a sticky and an image, offered as a template
  source = (await admin.req("POST", "/api/boards", { title: "週次ミーティング" })).json.board.id;
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#00ff00" } }).png().toBuffer();
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
  const src = (await admin.req("POST", `/api/assets?board=${source}`, f)).json.asset.src;
  const c = admin.connect(source);
  await c.synced;
  const w = (over: Partial<WidgetData>) =>
    createWidgetMap({ type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {}, v: 1, createdBy: adminId, createdAt: 1, updatedBy: adminId, updatedAt: 1, ...over } as Omit<WidgetData, "id">);
  getWidgetsMap(c.doc).set("f", w({ type: "frame", w: 800, h: 600, props: { title: "議題", showInToc: true } }));
  getWidgetsMap(c.doc).set("s", w({ x: 20, y: 40, text: "前回の宿題" }));
  getWidgetsMap(c.doc).set("i", w({ type: "image", x: 300, y: 40, w: 20, h: 20, props: { src, alt: "" } }));
  await until(() => c.providerInner.unsyncedChanges === 0);
  c.provider.destroy();
  // chat on the board must not travel with the template
  await admin.req("POST", `/api/boards/${source}/chat/room1`, { body: "内輪の話" }).catch(() => {});
});
afterAll(async () => {
  site.close();
  await t.stop();
});

describe("template files", () => {
  it("are offered for your own boards and for shared templates, nobody else's", async () => {
    expect((await download(user, source)).status).toBe(404);
    await admin.req("PUT", `/api/boards/${source}/template`, { shared: true, description: "毎週の定例に" });
    const r = await download(user, source);
    expect(r.status).toBe(200);
    expect(r.sha).toBe(sha(r.body));
    const e = unzipSync(r.body);
    const m = JSON.parse(strFromU8(e["manifest.json"]!));
    expect(m).toMatchObject({ format: "hiroba-board", title: "週次ミーティング", template: { description: "毎週の定例に", version: "1.0.0" } });
    expect(m.template.id).toMatch(/^[a-z0-9-]+$/);
    expect(Object.keys(e).sort()).toEqual(expect.arrayContaining(["board.yjs", "manifest.json"]));
    expect(Object.keys(e).filter((n) => n.startsWith("images/"))).toHaveLength(1);
    expect(e["chat.json"]).toBeUndefined();
    expect(e["calendar.json"]).toBeUndefined();
    v1 = withVersion((await download(admin, source)).body, "1.0.0", { id: "weekly" });
  });
});

describe("template catalogs", () => {
  it("are kept by the admin only", async () => {
    expect((await user.req("PUT", "/api/admin/template-catalogs", { catalogs: [`${base}/catalog.json`] })).status).toBe(403);
    files["/weekly-1.0.0.zip"] = v1;
    files["/catalog.json"] = JSON.stringify({
      name: "定番テンプレート",
      templates: [{ id: "weekly", name: "週次ミーティング", description: "毎週の定例に", version: "1.0.0", url: "weekly-1.0.0.zip", sha256: sha(v1) }],
    });
    expect((await admin.req("PUT", "/api/admin/template-catalogs", { catalogs: [`${base}/catalog.json`, `${base}/missing.json`] })).status).toBe(200);
    const r = await admin.req("GET", "/api/admin/template-catalog");
    expect(r.json.entries).toEqual([expect.objectContaining({ id: "weekly", catalog: "定番テンプレート", installed: null, update: false, url: `${base}/weekly-1.0.0.zip` })]);
    expect(r.json.errors).toEqual([expect.objectContaining({ catalog: `${base}/missing.json` })]);
  });

  it("install a template everyone can start from, with its images and without chat", async () => {
    const e = (await admin.req("GET", "/api/admin/template-catalog")).json.entries[0];
    const r = await admin.req("POST", "/api/admin/templates/install-url", { url: e.url, sha256: e.sha256, id: e.id, version: e.version, description: e.description });
    expect(r.status).toBe(200);
    expect(r.json.template).toMatchObject({ templateId: "weekly", version: "1.0.0", images: 1 });
    const list = (await user.req("GET", "/api/templates")).json.shared;
    expect(list).toEqual(expect.arrayContaining([expect.objectContaining({ id: r.json.template.id, title: "週次ミーティング", description: "毎週の定例に" })]));
    const made = await user.req("POST", "/api/boards/from-template", { template: r.json.template.id, title: "今週の定例" });
    expect(made.status).toBe(200);
    expect((await admin.req("GET", "/api/admin/template-catalog")).json.entries[0]).toMatchObject({ installed: "1.0.0", update: false });
  });

  it("refuse a file that does not match the catalog", async () => {
    files["/weekly-bad.zip"] = withVersion(v1, "1.0.0", { description: "書き換えられた" });
    const bad = await admin.req("POST", "/api/admin/templates/install-url", { url: `${base}/weekly-bad.zip`, sha256: sha(v1), id: "weekly" });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe("hash_mismatch");
    const other = withVersion(v1, "1.0.0", { id: "other" });
    files["/other.zip"] = other;
    const mismatch = await admin.req("POST", "/api/admin/templates/install-url", { url: `${base}/other.zip`, sha256: sha(other), id: "weekly" });
    expect(mismatch.json.error).toBe("id_mismatch");
    expect((await user.req("POST", "/api/admin/templates/install-url", { url: `${base}/weekly-1.0.0.zip` })).status).toBe(403);
  });

  it("show an update, and installing it replaces the old version", async () => {
    const before = (await user.req("GET", "/api/templates")).json.shared.filter((s: { title: string }) => s.title === "週次ミーティング");
    const v2 = withVersion(v1, "1.1.0");
    files["/weekly-1.1.0.zip"] = v2;
    files["/catalog.json"] = JSON.stringify({
      name: "定番テンプレート",
      templates: [{ id: "weekly", name: "週次ミーティング", description: "毎週の定例に", version: "1.1.0", url: "weekly-1.1.0.zip", sha256: sha(v2) }],
    });
    const e = (await admin.req("GET", "/api/admin/template-catalog")).json.entries[0];
    expect(e).toMatchObject({ installed: "1.0.0", update: true });
    const r = await admin.req("POST", "/api/admin/templates/install-url", { url: e.url, sha256: e.sha256, id: e.id, version: e.version });
    expect(r.json.template.version).toBe("1.1.0");
    const after = (await user.req("GET", "/api/templates")).json.shared.filter((s: { title: string }) => s.title === "週次ミーティング");
    // the original shared board plus one installed copy, now the new one
    expect(after).toHaveLength(before.length);
    expect(after.map((s: { id: string }) => s.id)).toContain(r.json.template.id);
    expect((await admin.req("GET", "/api/admin/template-catalog")).json.entries[0]).toMatchObject({ installed: "1.1.0", update: false });
  });

  it("can also be uploaded as a file, but a plain board export is not a template", async () => {
    const f = new FormData();
    f.append("file", new Blob([withVersion(v1, "2.0.0", { id: "weekly-upload" })], { type: "application/zip" }), "t.zip");
    const r = await admin.req("POST", "/api/admin/templates/install", f);
    expect(r.status).toBe(200);
    expect(r.json.template).toMatchObject({ templateId: "weekly-upload", version: "2.0.0" });
    const exp = await fetch(`${t.http}/api/boards/${source}/export`, { headers: { cookie: admin.cookie } });
    const g = new FormData();
    g.append("file", new Blob([new Uint8Array(await exp.arrayBuffer())], { type: "application/zip" }), "b.zip");
    const no = await admin.req("POST", "/api/admin/templates/install", g);
    expect(no.status).toBe(400);
    expect(no.json.error).toBe("not_template");
  });
});
