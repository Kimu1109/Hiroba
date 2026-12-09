/** Generates a realistic mixed board for performance tests. */
import * as Y from "yjs";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { generateNKeysBetween } from "fractional-indexing";

const COLORS = ["#fde68a", "#bbf7d0", "#bfdbfe", "#fecaca", "#e9d5ff", "#fed7aa"];
const WORDS = "アイデア 共有 予定 会議 デザイン 調査 企画 リリース メモ 確認 タスク 振り返り idea share plan draft".split(" ");

/**
 * Lays out `n` widgets on a grid of 160px cells in blocks of 10x10 cells,
 * each block wrapped in a frame. Mix: 55% sticky, 15% shape, 10% text,
 * 7% ink, 5% image, 5% button, + frames.
 */
export function seedBench(doc: Y.Doc, n: number, userId = "bench") {
  const images = Array.from({ length: 8 }, (_, i) => `/assets/sample-${i}.png`);
  const cols = Math.ceil(Math.sqrt(n * 1.6));
  const rowsTotal = Math.ceil(n / cols);
  const frameCount = Math.ceil(rowsTotal / 10) * Math.ceil(cols / 10);
  const zs = generateNKeysBetween(null, null, n + frameCount);
  let zi = 0;
  const now = Date.now();
  const base = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
    type: "sticky", x: 0, y: 0, w: 140, h: 140, rotation: 0, z: zs[zi++]!, locked: false, style: {}, props: {},
    v: 1, createdBy: userId, createdAt: now, updatedBy: userId, updatedAt: now, ...over,
  });
  doc.transact(() => {
    const ws = getWidgetsMap(doc);
    const meta = getMetaMap(doc);
    meta.set("title", `bench ${n}`);
    meta.set("visibility", "link");
    // frames first (lowest z)
    const rows = Math.ceil(n / cols);
    for (let by = 0; by < rows; by += 10) {
      for (let bx = 0; bx < cols; bx += 10) {
        ws.set(`frame-${bx}-${by}`, createWidgetMap(base({
          type: "frame", x: bx * 160 - 20, y: by * 160 - 50, w: Math.min(10, cols - bx) * 160 + 20, h: Math.min(10, rows - by) * 160 + 50,
          props: { title: `エリア ${bx / 10 + 1}-${by / 10 + 1}`, showInToc: true }, style: { fill: "rgba(0,0,0,0.025)" },
        })));
      }
    }
    for (let i = 0; i < n; i++) {
      const cx = (i % cols) * 160;
      const cy = Math.floor(i / cols) * 160;
      const r = (i * 2654435761) % 100; // deterministic spread
      const word = WORDS[i % WORDS.length]!;
      const id = `w${i}`;
      let w: Omit<WidgetData, "id">;
      if (r < 55) {
        w = base({ type: "sticky", x: cx, y: cy, style: { fill: COLORS[i % COLORS.length]! }, text: `${word} #${i}\n${WORDS[(i * 7) % WORDS.length]}について` });
      } else if (r < 70) {
        w = base({ type: "shape", x: cx, y: cy + 20, h: 100, props: { shape: (["rect", "ellipse", "diamond"] as const)[i % 3] }, style: { fill: COLORS[(i + 2) % COLORS.length]!, stroke: "#334155" }, text: word });
      } else if (r < 80) {
        w = base({ type: "text", x: cx, y: cy + 40, h: 60, text: `${word}: テキスト ${i}`, style: { fontSize: 18 } });
      } else if (r < 87) {
        const pts: number[] = [];
        for (let k = 0; k <= 24; k++) pts.push(10 + k * 5, 70 + Math.sin(k / 3 + i) * 40);
        w = base({ type: "ink", x: cx, y: cy, props: { points: pts, color: "#1e293b", width: 3 } });
      } else if (r < 92) {
        w = base({ type: "image", x: cx, y: cy + 15, h: 110, props: { src: images[i % images.length]!, alt: "sample" } });
      } else {
        w = base({ type: "button", x: cx + 10, y: cy + 50, w: 120, h: 40, props: { label: `→ ${word}`, action: { kind: "jumpToPoint", x: 0, y: 0, zoom: 1 } } });
      }
      ws.set(id, createWidgetMap(w));
    }
  });
}
