/** Static exports carry the font slices their text needs (M8, D58). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
let boardId = "";

beforeAll(async () => {
  const dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await writeFile(join(dist, "index.html"), "<!doctype html><html><head><title>x</title></head><body><div id=\"root\"></div></body></html>");
  await mkdir(join(dist, "static"));
  const face = (family: string, weight: number, file: string, range: string) =>
    `@font-face{font-family:${family};font-style:normal;font-display:swap;font-weight:${weight};src:url(./${file})format("woff2");unicode-range:${range}}`;
  await writeFile(
    join(dist, "static", "fonts-abc.css"),
    [
      face("Noto Sans JP", 400, "sans-kana.woff2", "U+3040-309F"), // hiragana
      face("Noto Sans JP", 400, "sans-cjk.woff2", "U+4E00-9FFF"),
      face("Noto Sans JP", 700, "sans-kana-bold.woff2", "U+3040-309F"),
      face("Noto Serif JP", 400, "serif-kana.woff2", "U+3040-309F"),
      face("Noto Serif JP", 400, "serif-latin.woff2", "U+0000-00FF"),
      face("Klee One", 400, "hand-kana.woff2", "U+3040-309F"),
    ].join(""),
  );
  for (const f of ["sans-kana", "sans-cjk", "sans-kana-bold", "serif-kana", "serif-latin", "hand-kana"]) await writeFile(join(dist, "static", `${f}.woff2`), f);
  t = await startServer({ webDist: dist });
  Object.assign(owner, { t });
  const id = (await owner.signup("owner")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "B" })).json.board.id;
  const c = owner.connect(boardId);
  await c.synced;
  const w = (over: Partial<WidgetData>) =>
    createWidgetMap({ type: "sticky", x: 0, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {}, v: 1, createdBy: id, createdAt: 1, updatedBy: id, updatedAt: 1, ...over } as Omit<WidgetData, "id">);
  getWidgetsMap(c.doc).set("a", w({ text: "ひらがな" })); // ゴシック (default), regular
  getWidgetsMap(c.doc).set("b", w({ x: 200, text: "みんちょう", style: { fontFamily: "serif" } }));
  await until(() => c.providerInner.unsyncedChanges === 0);
  c.provider.destroy();
});
afterAll(() => t.stop());

describe("fonts in static exports", () => {
  it("include only the fonts and character ranges the page uses", async () => {
    const r = await fetch(`${t.http}/api/boards/${boardId}/static`, { headers: { cookie: owner.cookie } });
    const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
    const fonts = Object.keys(files).filter((n) => n.startsWith("fonts/")).sort();
    expect(fonts).toContain("fonts/fonts.css");
    expect(fonts).toContain("fonts/sans-kana.woff2");
    expect(fonts).toContain("fonts/serif-kana.woff2");
    expect(fonts).not.toContain("fonts/sans-kana-bold.woff2"); // nothing bold
    expect(fonts).not.toContain("fonts/hand-kana.woff2"); // font not used
    const html = strFromU8(files["index.html"]!);
    expect(html).toContain('<link rel="stylesheet" href="fonts/fonts.css">');
    expect(strFromU8(files["fonts/fonts.css"]!)).toContain("url(sans-kana.woff2)");
  });
});
