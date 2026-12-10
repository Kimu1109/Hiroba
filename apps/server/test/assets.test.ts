import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const viewer = new Client(null as never);
let boardId = "";

beforeAll(async () => {
  t = await startServer({ maxUploadMb: 1 });
  Object.assign(owner, { t });
  Object.assign(viewer, { t });
  await owner.signup("owner");
  await viewer.signup("viewer");
  boardId = (await owner.req("POST", "/api/boards", { title: "img" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
  await viewer.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
});
afterAll(() => t.stop());

const form = (buf: Buffer, name: string, type: string) => {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(buf)], { type }), name);
  return f;
};

/** A 1600x1200 JPEG carrying EXIF with GPS-like data and a rotation flag. */
const photo = () =>
  sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 200, g: 120, b: 60 } } })
    .jpeg()
    .withMetadata({ orientation: 6, exif: { IFD0: { Artist: "secret-person", Copyright: "gps 35.68,139.76" } } })
    .toBuffer();

describe("assets", () => {
  it("stores a photo without metadata, auto-rotated, in three sizes", async () => {
    const buf = await photo();
    expect(buf.toString("latin1")).toContain("secret-person");
    const r = await owner.req("POST", `/api/assets?board=${boardId}`, form(buf, "p.jpg", "image/jpeg"));
    expect(r.status).toBe(200);
    const { hash, width, height, src } = r.json.asset;
    expect(src).toBe(`/assets/${hash}`);
    expect([width, height]).toEqual([1200, 1600]); // orientation 6 = rotated 90°

    const orig = await fetch(`${t.http}/assets/${hash}/orig`);
    expect(orig.headers.get("content-type")).toBe("image/jpeg");
    expect(orig.headers.get("cache-control")).toContain("immutable");
    expect(orig.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Buffer.from(await orig.arrayBuffer());
    expect(bytes.toString("latin1")).not.toContain("secret-person");
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();

    for (const [size, px] of [["1024", 1024], ["256", 256]] as const) {
      const v = await fetch(`${t.http}/assets/${hash}/${size}`);
      expect(v.headers.get("content-type")).toBe("image/webp");
      const m = await sharp(Buffer.from(await v.arrayBuffer())).metadata();
      expect(Math.max(m.width!, m.height!)).toBe(px);
    }

    // same bytes again: deduplicated, same hash
    const again = await owner.req("POST", `/api/assets?board=${boardId}`, form(buf, "copy.jpg", "image/jpeg"));
    expect(again.json.asset.hash).toBe(hash);
  });

  it("rejects SVG and non-images", async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
    expect((await owner.req("POST", `/api/assets?board=${boardId}`, form(svg, "x.svg", "image/svg+xml"))).status).toBe(415);
    expect((await owner.req("POST", `/api/assets?board=${boardId}`, form(Buffer.from("hello"), "x.png", "image/png"))).status).toBe(415);
  });

  it("enforces size limits and board permissions", async () => {
    const big = Buffer.alloc(1.5 * 1024 * 1024, 1);
    expect((await owner.req("POST", `/api/assets?board=${boardId}`, form(big, "big.png", "image/png"))).status).toBe(413);
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).png().toBuffer();
    expect((await viewer.req("POST", `/api/assets?board=${boardId}`, form(png, "a.png", "image/png"))).status).toBe(403);
    expect((await new Client(t).req("POST", `/api/assets?board=${boardId}`, form(png, "a.png", "image/png"))).status).toBe(401);
  });

  it("404s unknown and malformed asset paths", async () => {
    expect((await fetch(`${t.http}/assets/${"0".repeat(64)}/orig`)).status).toBe(404);
    expect((await fetch(`${t.http}/assets/../../etc/passwd/orig`)).status).toBe(404);
    expect((await fetch(`${t.http}/assets/abc/999`)).status).toBe(404);
  });
});
