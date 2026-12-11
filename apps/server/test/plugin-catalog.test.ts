import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { newer } from "../src/routes/plugins.ts";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
let site: Server;
let base = "";
const admin = new Client(null as never);
const example = new URL("../../../plugins/examples/vote/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", example), "utf8"));
const html = readFileSync(new URL("index.html", example), "utf8");
const zip = (version: string, h = html) => zipSync({ "manifest.json": strToU8(JSON.stringify({ ...manifest, version })), "index.html": strToU8(h) });
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const files: Record<string, Uint8Array | string> = {};
// (zips carry a timestamp: keep the exact bytes the catalog's sha256 was taken from)
let v1: Uint8Array;

beforeAll(async () => {
  site = createServer((req, res) => {
    const f = files[req.url!];
    if (f === undefined) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": typeof f === "string" ? "application/json" : "application/zip" }).end(f);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  v1 = zip("1.0.0");
  files["/vote-1.0.0.zip"] = v1;
  files["/catalog.json"] = JSON.stringify({ name: "テストのカタログ", plugins: [{ id: "vote", name: "投票", description: "投票します", version: "1.0.0", url: "vote-1.0.0.zip", sha256: sha(v1) }] });
  t = await startServer({ allowPrivateFetch: true });
  Object.assign(admin, { t });
  await admin.signup("admin");
});
afterAll(async () => {
  site.close();
  await t.stop();
});

describe("plugin distribution", () => {
  it("compares versions", () => {
    expect(newer("1.10.0", "1.9.9")).toBe(true);
    expect(newer("1.0.0", "1.0.0")).toBe(false);
    expect(newer("0.9.0", "1.0.0")).toBe(false);
  });

  it("lists catalogs the admin sets, with what is installed", async () => {
    expect((await new Client(t).req("GET", "/api/admin/plugin-catalog")).status).toBe(401);
    expect((await admin.req("PUT", "/api/admin/plugin-catalogs", { catalogs: [`${base}/catalog.json`, `${base}/missing.json`] })).status).toBe(200);
    const r = await admin.req("GET", "/api/admin/plugin-catalog");
    expect(r.json.entries).toMatchObject([{ id: "vote", version: "1.0.0", catalog: "テストのカタログ", installed: null, update: false, url: `${base}/vote-1.0.0.zip` }]);
    expect(r.json.errors).toHaveLength(1); // the missing one, reported but not blocking
  });

  it("installs from the catalog only when the zip matches its sha256", async () => {
    const entry = (await admin.req("GET", "/api/admin/plugin-catalog")).json.entries[0];
    // someone swapped the file on the server
    files["/vote-1.0.0.zip"] = zip("1.0.0", html.replace("投票", "偽物"));
    const bad = await admin.req("POST", "/api/admin/plugins/install-url", { url: entry.url, sha256: entry.sha256, id: entry.id });
    expect(bad.status).toBe(400);
    expect(bad.json.message).toMatch(/一致しません/);
    files["/vote-1.0.0.zip"] = v1;
    const ok = await admin.req("POST", "/api/admin/plugins/install-url", { url: entry.url, sha256: entry.sha256, id: entry.id });
    expect(ok.json.plugin).toMatchObject({ id: "vote", version: "1.0.0" });
    // and the zip must hold the plugin the catalog named
    expect((await admin.req("POST", "/api/admin/plugins/install-url", { url: entry.url, sha256: entry.sha256, id: "other" })).status).toBe(400);
  });

  it("shows and applies updates", async () => {
    const v2 = zip("1.1.0");
    files["/vote-1.1.0.zip"] = v2;
    files["/catalog.json"] = JSON.stringify({ name: "テストのカタログ", plugins: [{ id: "vote", name: "投票", version: "1.1.0", url: "vote-1.1.0.zip", sha256: sha(v2) }] });
    const e = (await admin.req("GET", "/api/admin/plugin-catalog")).json.entries[0];
    expect(e).toMatchObject({ installed: "1.0.0", version: "1.1.0", update: true });
    await admin.req("POST", "/api/admin/plugins/install-url", { url: e.url, sha256: e.sha256, id: e.id });
    expect((await admin.req("GET", "/api/admin/plugin-catalog")).json.entries[0]).toMatchObject({ installed: "1.1.0", update: false });
  });

  it("downloads an installed plugin as a zip that installs again", async () => {
    const r = await fetch(`${t.http}/api/admin/plugins/vote/download`, { headers: { cookie: admin.cookie } });
    const buf = new Uint8Array(await r.arrayBuffer());
    expect(r.headers.get("x-plugin-sha256")).toBe(sha(buf));
    const files2 = unzipSync(buf);
    expect(JSON.parse(strFromU8(files2["manifest.json"]!))).toMatchObject({ id: "vote", version: "1.1.0" });
    expect(strFromU8(files2["index.html"]!)).toBe(html);
  });

  it("only fetches https in production", async () => {
    t.config.allowPrivateFetch = false;
    try {
      const r = await admin.req("POST", "/api/admin/plugins/install-url", { url: `${base}/vote-1.1.0.zip` });
      expect(r.status).toBe(400);
      expect(r.json.message).toMatch(/https/);
      // an https URL to a private address is still refused (SSRF rules)
      const p = await admin.req("POST", "/api/admin/plugins/install-url", { url: "https://127.0.0.1/x.zip" });
      expect(p.status).toBe(502);
    } finally {
      t.config.allowPrivateFetch = true;
    }
  });
});
