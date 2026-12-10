import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { checkWidgetSchema, embedFrameUrl, parseHostList } from "@hiroba/shared";
import { isPublicAddress, parsePreview, safeFetch } from "../src/linkpreview.ts";
import { Client, startServer, type TestServer } from "./helpers.ts";

describe("which addresses link previews may reach", () => {
  it.each([
    ["8.8.8.8", true],
    ["1.1.1.1", true],
    ["2606:4700:4700::1111", true],
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false], // cloud metadata
    ["100.64.0.1", false],
    ["0.0.0.0", false],
    ["224.0.0.1", false],
    ["255.255.255.255", false],
    ["::1", false],
    ["::", false],
    ["fe80::1", false],
    ["fd00::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["::ffff:8.8.8.8", false],
    ["64:ff9b::7f00:1", false],
    ["2002:7f00:1::", false],
    ["[::1]", false],
    ["not an ip", false],
  ])("%s → %s", (addr, ok) => expect(isPublicAddress(addr)).toBe(ok));

  it("refuses private hosts, odd ports and credentials before connecting", async () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://[::1]/",
      "http://localhost/",
      "http://foo.localhost/",
      "http://2130706433/", // 127.0.0.1 as a number
      "http://0x7f.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "https://example.com:8443/",
      "http://user:pass@example.com/",
      "file:///etc/passwd",
      "gopher://example.com/",
    ])
      await expect(safeFetch(url, { maxBytes: 1000, accept: "*/*" }), url).rejects.toThrow();
  });
});

describe("iframe URLs", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ?t=90", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90"],
    ["https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=65"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"],
    ["https://www.youtube.com/watch?v=bad\"id", null],
    ["https://vimeo.com/76979871", "https://player.vimeo.com/video/76979871"],
    ["https://www.google.com/maps/embed?pb=!1m18", "https://www.google.com/maps/embed?pb=!1m18"],
    ["https://www.google.com/search?q=x", null],
    ["https://embed.example.org/widget/1", "https://embed.example.org/widget/1"],
    ["https://sub.embed.example.org/w", "https://sub.embed.example.org/w"],
    ["http://embed.example.org/w", null], // http pages are never framed
    ["https://evilembed.example.org/w", null],
    ["https://example.com/", null],
    ["javascript:alert(1)", null],
  ])("%s", (url, want) => expect(embedFrameUrl(url, ["embed.example.org"])).toBe(want));

  it("parses EMBED_ALLOWED_HOSTS", () => {
    expect(parseHostList(" https://a.example.com/x, b.example.org  bad c")).toEqual(["a.example.com", "b.example.org"]);
  });

  it("only allows http(s) links in embed widgets", () => {
    const w = (url: string) => ({
      id: "e1", type: "embed", x: 0, y: 0, w: 300, h: 200, rotation: 0, z: "a0", locked: false, style: {},
      props: { url, mode: "card" }, v: 1, createdBy: "u", createdAt: 0, updatedBy: "u", updatedAt: 0,
    });
    expect(checkWidgetSchema(w("https://example.com/"))).toBeNull();
    expect(checkWidgetSchema(w(""))).toBeNull();
    expect(checkWidgetSchema(w("javascript:alert(1)"))).toMatch(/schema/);
    expect(checkWidgetSchema(w("data:text/html,<script>"))).toMatch(/schema/);
  });
});

describe("reading previews from HTML", () => {
  it("prefers Open Graph tags and resolves relative images", () => {
    const html = `<html><head><title>Fallback</title>
      <meta property="og:title" content="Tom &amp; Jerry&#39;s page">
      <meta content="A description" name="description">
      <meta property='og:image' content='/img/a.png'>
      <meta property="og:site_name" content="Example">
      </head><body><meta property="og:title" content="ignored"></body></html>`;
    expect(parsePreview(Buffer.from(html), "text/html; charset=utf-8", "https://example.com/post/1")).toEqual({
      title: "Tom & Jerry's page",
      description: "A description",
      siteName: "Example",
      imageUrl: "https://example.com/img/a.png",
    });
  });

  it("decodes Shift_JIS pages", () => {
    const sjis = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]); // こんにちは
    const html = Buffer.concat([Buffer.from('<head><meta charset="Shift_JIS"><title>'), sjis, Buffer.from("</title></head>")]);
    expect(parsePreview(html, "text/html", "http://example.jp/").title).toBe("こんにちは");
  });

  it("never keeps a javascript: image", () => {
    expect(parsePreview(Buffer.from('<meta property="og:image" content="javascript:alert(1)">'), "text/html", "https://x.example/").imageUrl).toBe("");
  });
});

describe("/api/og", () => {
  let site: Server;
  let siteUrl = "";
  let t: TestServer;
  let open: TestServer;
  let hits = 0;

  beforeAll(async () => {
    const png = await sharp({ create: { width: 1200, height: 630, channels: 3, background: "#3366ff" } }).png().toBuffer();
    site = createServer((req, res) => {
      hits++;
      if (req.url === "/moved") return res.writeHead(302, { location: "/page" }).end();
      if (req.url === "/page")
        return res
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(`<head><meta property="og:title" content="ひろばの記事"><meta property="og:image" content="/og.png"><meta name="description" content="説明文"></head>`);
      if (req.url === "/og.png") return res.writeHead(200, { "content-type": "image/png" }).end(png);
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    t = await startServer();
    open = await startServer({ previewAllowPrivate: true });
  });
  afterAll(async () => {
    site.close();
    await t.stop();
    await open.stop();
  });

  it("refuses to fetch private addresses", async () => {
    const r = await new Client(t).req("GET", `/api/og?url=${encodeURIComponent(`${siteUrl}/page`)}`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: false, title: "", image: null });
    expect(hits).toBe(0);
  });

  it("rejects non-http URLs", async () => {
    expect((await new Client(t).req("GET", `/api/og?url=${encodeURIComponent("file:///etc/passwd")}`)).status).toBe(400);
  });

  it("follows redirects, reads the page, and serves a re-encoded thumbnail; then answers from the cache", async () => {
    const c = new Client(open);
    const r = await c.req("GET", `/api/og?url=${encodeURIComponent(`${siteUrl}/moved#frag`)}`);
    expect(r.json).toMatchObject({ ok: true, title: "ひろばの記事", description: "説明文", siteName: "127.0.0.1" });
    expect(r.json.image).toMatch(/^\/og\/[0-9a-f]{32}\.webp$/);
    const img = await fetch(open.http + r.json.image);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect(img.headers.get("content-security-policy")).toContain("sandbox");
    const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(640);
    const before = hits;
    expect((await c.req("GET", `/api/og?url=${encodeURIComponent(`${siteUrl}/moved`)}`)).json.title).toBe("ひろばの記事");
    expect(hits).toBe(before);
    expect((await c.req("GET", "/og/../../etc/passwd")).status).toBe(404);
  });

  it("lets the iframe hosts through the CSP", async () => {
    const r = await new Client(t).req("GET", "/api/me");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("frame-src 'self' https://www.youtube-nocookie.com");
    expect(csp).toContain("https://embed.example.org https://*.embed.example.org");
    expect(r.json.config.embedHosts).toEqual(["embed.example.org"]);
  });
});
