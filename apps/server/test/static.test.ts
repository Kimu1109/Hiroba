import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
let dist = "";

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await mkdir(join(dist, "static"));
  await writeFile(join(dist, "index.html"), "<!doctype html><title>app</title>");
  await writeFile(join(dist, "static", "app-1.js"), "console.log(1)");
  t = await startServer({ webDist: dist });
});
afterAll(() => t.stop());

const get = async (path: string) => {
  const r = await fetch(t.http + path);
  return { status: r.status, type: r.headers.get("content-type") ?? "", body: await r.text(), csp: r.headers.get("content-security-policy") };
};

describe("serving the web app", () => {
  it("serves index.html for / and client-side routes", async () => {
    for (const path of ["/", "/boards", "/b/abc", "/invite/xyz", "/bench?n=10"]) {
      const r = await get(path);
      expect(r.status, path).toBe(200);
      expect(r.body).toContain("<title>app</title>");
      expect(r.csp).toContain("script-src 'self'");
    }
  });

  it("serves built files, including ones added after start (rebuilds)", async () => {
    const js = await get("/static/app-1.js");
    expect(js.status).toBe(200);
    expect(js.type).toContain("javascript");
    await writeFile(join(dist, "static", "app-2.js"), "console.log(2)");
    expect((await get("/static/app-2.js")).type).toContain("javascript");
  });

  it("returns real 404s for missing files and API paths, never the HTML page", async () => {
    for (const path of ["/static/missing.js", "/api/nope", "/assets/zzz/256"]) {
      const r = await get(path);
      expect(r.status, path).toBe(404);
      expect(r.body).not.toContain("<title>app</title>");
    }
  });
});
