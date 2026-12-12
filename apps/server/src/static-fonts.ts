/**
 * Fonts for static site exports (M8, D58): from the web build's font
 * stylesheet, the slices (one file per character range) of the fonts a page
 * uses that hold characters on the page, with a stylesheet pointing at them.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { FONT_FAMILIES, type StaticFont } from "@hiroba/shared";

interface Face {
  family: string;
  weight: number;
  ranges: [number, number][];
  file: string;
  css: string;
}

let cache: { dir: string; faces: Face[] } | null = null;

async function faces(webDist: string): Promise<Face[]> {
  const dir = join(webDist, "static");
  if (cache?.dir === dir) return cache.faces;
  const name = (await readdir(dir).catch(() => [] as string[])).find((f) => /^fonts-.*\.css$/.test(f));
  const css = name ? await readFile(join(dir, name), "utf8") : "";
  const out: Face[] = [];
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const body = m[1]!;
    const family = /font-family:\s*"?([^";]+?)"?\s*;/.exec(body)?.[1]?.trim();
    const weight = Number(/font-weight:\s*(\d+)/.exec(body)?.[1] ?? 400);
    const file = /url\(\.?\/?([^)"']+\.woff2)\)/.exec(body)?.[1];
    const ranges = (/unicode-range:\s*([^;]+)/.exec(body)?.[1] ?? "U+0-10FFFF").split(",").map((r) => {
      const [a, b] = r.trim().replace(/^U\+/i, "").split("-");
      return [parseInt(a!, 16), parseInt(b ?? a!, 16)] as [number, number];
    });
    if (family && file && !file.includes("/")) out.push({ family, weight, ranges, file, css: body });
  }
  cache = { dir, faces: out };
  return out;
}

/** The text a visitor reads on the page (tags, styles and scripts removed). */
function pageText(html: string): string {
  return html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(lt|gt|amp|quot|#39);/g, (_, e: string) => ({ lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'" })[e]!);
}

/** Font files (name → bytes) and the stylesheet for them; empty when the build has no fonts (FONTS=system or a dev build). */
export async function fontsForPage(webDist: string, html: string, used: StaticFont[]): Promise<{ css: string; files: Map<string, Buffer> }> {
  const files = new Map<string, Buffer>();
  if (!webDist || !used.length) return { css: "", files };
  const all = await faces(webDist);
  if (!all.length) return { css: "", files };
  const codes = new Set<number>();
  for (const ch of pageText(html)) codes.add(ch.codePointAt(0)!);
  const css: string[] = [];
  for (const u of used) {
    const family = FONT_FAMILIES[u.kind];
    for (const f of all) {
      if (f.family !== family || (f.weight > 400 && !u.bold)) continue;
      if (![...codes].some((c) => f.ranges.some(([a, b]) => c >= a && c <= b))) continue;
      const buf = await readFile(join(webDist, "static", f.file)).catch(() => null);
      if (!buf) continue;
      files.set(f.file, buf);
      css.push(`@font-face{${f.css.replace(/url\([^)]*\)/, `url(${f.file})`)}}`);
    }
  }
  return { css: css.join("\n"), files };
}
