import { describe, expect, it, beforeEach } from "vitest";
import * as Y from "yjs";
import {
  BoardGuard,
  boardLinksOf,
  createWidgetMap,
  getMetaMap,
  getWidgetsMap,
  gridCss,
  isDarkBackground,
  parseBoardHref,
  readBackground,
  renderSiteIndex,
  renderStaticSite,
  snapTo,
  splitLinks,
  type Actor,
  type WidgetData,
} from "../src/index.ts";

const owner: Actor = { role: "owner", userId: "ow" };
const editor: Actor = { role: "editor", userId: "ed" };
const guest: Actor = { role: "guest", userId: "g1" };

const base = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 0, y: 0, w: 200, h: 200, rotation: 0, z: "a0", locked: false,
  style: {}, props: {}, v: 1, createdBy: "ed", createdAt: 1, updatedBy: "ed", updatedAt: 1, ...over,
});

let real: Y.Doc;
let guard: BoardGuard;

function edit(actor: Actor, fn: (doc: Y.Doc) => void) {
  const c = BoardGuard.clone(real);
  const sv = Y.encodeStateVector(real);
  fn(c);
  const update = Y.encodeStateAsUpdate(c, sv);
  const r = guard.check(update, actor, { visibility: "public-edit", guestPolicy: { canEdit: true, canChat: true, canUploadImage: false, canSetDisplayName: true, editableFrameIds: [], canEditOthers: true, canVote: true, canReact: true } });
  if (r.ok) Y.applyUpdate(real, update);
  return r;
}

/** A text widget whose rich text holds one link. */
function richWithLink(doc: Y.Doc, id: string, href: string, label = "リンク") {
  const m = createWidgetMap(base({ type: "text", rich: "" }));
  getWidgetsMap(doc).set(id, m);
  const f = m.get("rich") as Y.XmlFragment;
  const p = f.get(0) as Y.XmlElement;
  const t = new Y.XmlText();
  p.insert(0, [t]);
  t.insert(0, label, { link: { href } });
}

beforeEach(() => {
  real = new Y.Doc();
  getWidgetsMap(real);
  getMetaMap(real);
  guard = new BoardGuard(real);
});

describe("board background (D71)", () => {
  it("editors may set a checked background, but no other setting", () => {
    expect(edit(editor, (d) => getMetaMap(d).set("background", { color: "#bfdbfe", pattern: "lines", gridSize: 40 })).ok).toBe(true);
    expect(edit(editor, (d) => getMetaMap(d).set("background", { color: "#123456", pattern: "lines", gridSize: 40 })).ok).toBe(false);
    expect(edit(editor, (d) => getMetaMap(d).set("background", { pattern: "dots", gridSize: 4 })).ok).toBe(false);
    expect(edit(editor, (d) => getMetaMap(d).set("background", { pattern: "dots", gridSize: 20, css: "x" })).ok).toBe(false);
    expect(edit(editor, (d) => getMetaMap(d).set("defaultFont", "serif")).ok).toBe(false);
    expect(edit(guest, (d) => getMetaMap(d).set("background", { pattern: "none", gridSize: 20 })).ok).toBe(false);
    // the owner is checked too
    expect(edit(owner, (d) => getMetaMap(d).set("background", { pattern: "stripes", gridSize: 20 })).ok).toBe(false);
    expect(edit(owner, (d) => getMetaMap(d).delete("background")).ok).toBe(true);
  });

  it("reads, snaps and draws the grid", () => {
    expect(readBackground(undefined)).toEqual({ pattern: "dots", gridSize: 24 });
    expect(readBackground({ pattern: "x" })).toEqual({ pattern: "dots", gridSize: 24 });
    expect(isDarkBackground({ color: "#1e293b", pattern: "none", gridSize: 20 })).toBe(true);
    expect(isDarkBackground({ color: "#fde68a", pattern: "none", gridSize: 20 })).toBe(false);
    expect(snapTo(37, 20)).toBe(40);
    expect(snapTo(-9, 20)).toBe(-0);
    expect(gridCss({ pattern: "dots", gridSize: 20 }, 1).backgroundSize).toBe("20px 20px");
    // too fine: every 5th line, then nothing
    expect(gridCss({ pattern: "dots", gridSize: 20 }, 0.2).backgroundSize).toBe("20px 20px");
    expect(gridCss({ pattern: "dots", gridSize: 8 }, 0.1)).toEqual({});
    expect(gridCss({ pattern: "none", gridSize: 20 }, 1)).toEqual({});
  });

  it("shows in the static export", () => {
    getMetaMap(real).set("background", { color: "#1e293b", pattern: "lines", gridSize: 30 });
    getWidgetsMap(real).set("t", createWidgetMap(base({ type: "text", text: "暗い地" })));
    const canvas = renderStaticSite(real, { title: "B", imagePath: () => null, layout: "canvas" }).html;
    expect(canvas).toContain("#vp{background:#1e293b}");
    expect(canvas).toContain("linear-gradient");
    expect(canvas).toContain("color:#f1f5f9");
    const article = renderStaticSite(real, { title: "B", imagePath: () => null }).html;
    expect(article).toContain(".stage{background:#1e293b}");
  });
});

describe("text links to boards (D69)", () => {
  it("parses only the relative form", () => {
    expect(parseBoardHref("/b/abc")).toEqual({ boardId: "abc" });
    expect(parseBoardHref("/b/abc#w=w1")).toEqual({ boardId: "abc", widgetId: "w1" });
    expect(parseBoardHref("https://x/b/abc")).toBeNull();
    expect(parseBoardHref("/b/abc/../x")).toBeNull();
    expect(parseBoardHref("javascript:alert(1)")).toBeNull();
  });

  it("are counted as links of the board", () => {
    richWithLink(real, "t1", "/b/other#w=f1");
    richWithLink(real, "t2", "https://example.com");
    richWithLink(real, "t3", "/b/self");
    expect(boardLinksOf(real, "self")).toEqual(["other"]);
  });

  it("become site links, jumps or nothing in the static export", () => {
    richWithLink(real, "t1", "/b/other#w=f1", "向こう");
    richWithLink(real, "t2", "/b/self#w=t1", "ここ");
    richWithLink(real, "t3", "/b/gone", "消えた");
    const html = renderStaticSite(real, {
      title: "B",
      imagePath: () => null,
      layout: "canvas",
      boardId: "self",
      boardHref: (t) => (t.boardId === "other" ? `../other-slug/index.html#w=${t.widgetId}` : null),
    }).html;
    expect(html).toContain('<a href="../other-slug/index.html#w=f1">向こう</a>');
    expect(html).toContain('<a href="#w=t1">ここ</a>');
    expect(html).toContain("消えた");
    expect(html).not.toContain("/b/gone");
    // a public page elsewhere opens in a new tab
    const pub = renderStaticSite(real, { title: "B", imagePath: () => null, boardHref: (t) => (t.boardId === "other" ? "https://h/s/o" : null) }).html;
    expect(pub).toContain('href="https://h/s/o" rel="noopener noreferrer nofollow" target="_blank">向こう');
  });

  it("refuses a strange link back from the caller", () => {
    getWidgetsMap(real).set("b", createWidgetMap(base({ type: "button", props: { label: "行く", action: { kind: "openBoard", boardId: "x" } } })));
    const html = renderStaticSite(real, { title: "B", imagePath: () => null, boardHref: () => "javascript:alert(1)" }).html;
    expect(html).not.toContain("javascript:");
  });
});

describe("web addresses in plain text (D69)", () => {
  it("splits text into runs and links", () => {
    expect(splitLinks("見て https://example.com/a?b=1. ね")).toEqual([
      { text: "見て " },
      { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
      { text: ". ね" },
    ]);
    expect(splitLinks("資料（https://x.jp/p）を")).toEqual([{ text: "資料（" }, { text: "https://x.jp/p", href: "https://x.jp/p" }, { text: "）を" }]);
    expect(splitLinks("なし")).toEqual([{ text: "なし" }]);
  });

  it("are links in the static export, still escaped", () => {
    getWidgetsMap(real).set("s", createWidgetMap(base({ text: '<b>x</b> https://example.com/"q' })));
    const html = renderStaticSite(real, { title: "B", imagePath: () => null }).html;
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain('<a href="https://example.com/" rel="noopener noreferrer nofollow" target="_blank">https://example.com/</a>');
  });
});

describe("site front page (D70)", () => {
  it("lists the boards, escaped", () => {
    const html = renderSiteIndex({ name: "<サイト>", boards: [{ slug: "a", title: "最初" }, { slug: "b", title: "次", description: "説明" }] });
    expect(html).toContain("&lt;サイト&gt;");
    expect(html).toContain('href="a/index.html"');
    expect(html.indexOf("最初")).toBeLessThan(html.indexOf("次"));
  });

  it("pages link back home", () => {
    const html = renderStaticSite(real, { title: "B", imagePath: () => null, home: { href: "../index.html", name: "サイト" } }).html;
    expect(html).toContain('<a class="home" href="../index.html">← サイト</a>');
  });
});
