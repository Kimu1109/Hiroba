import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as Y from "yjs";
import { RichView } from "../src/richtext.tsx";

function fragment(build: (f: Y.XmlFragment) => void) {
  const doc = new Y.Doc();
  const f = doc.getXmlFragment("f");
  build(f);
  return f;
}

describe("RichView", () => {
  it("renders headings, marks, lists and safe links", () => {
    const f = fragment((f) => {
      const h = new Y.XmlElement("heading");
      h.setAttribute("level", "2" as never);
      h.insert(0, [new Y.XmlText("Title")]);
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      p.insert(0, [t]);
      const ul = new Y.XmlElement("bulletList");
      const li = new Y.XmlElement("listItem");
      const lp = new Y.XmlElement("paragraph");
      lp.insert(0, [new Y.XmlText("item")]);
      li.insert(0, [lp]);
      ul.insert(0, [li]);
      f.insert(0, [h, p, ul]);
      t.insert(0, "bold", { bold: {} });
      t.insert(4, " link", { link: { href: "https://example.com" } });
    });
    const html = renderToStaticMarkup(<RichView fragment={f} />);
    expect(html).toContain("<h2>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toMatch(/<ul><li><p>.*item/);
  });

  it("never renders script URLs or unknown elements as markup", () => {
    const f = fragment((f) => {
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      p.insert(0, [t]);
      const evil = new Y.XmlElement("script");
      evil.insert(0, [new Y.XmlText("alert(1)")]);
      const img = new Y.XmlElement("img");
      img.setAttribute("onerror", "alert(1)" as never);
      f.insert(0, [p, evil, img]);
      t.insert(0, "click", { link: { href: "javascript:alert(1)" } });
      t.insert(5, "<b>raw</b>");
    });
    const html = renderToStaticMarkup(<RichView fragment={f} />);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;raw&lt;/b&gt;");
  });
});
