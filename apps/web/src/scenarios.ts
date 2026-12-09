/**
 * In-page performance scenarios, driven by requestAnimationFrame through the
 * same Camera API the input handlers use. Called by bench/render-bench.mjs.
 */
import type { Camera } from "./camera.ts";
import type { BoardStore } from "./store.ts";

export interface ScenarioResult {
  name: string;
  frames: number;
  fps: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  over33ms: number;
  maxRendered: number;
}

const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runScenario(
  camera: Camera,
  store: BoardStore,
  name: string,
  ms = 4000,
  stats: () => { rendered: number; mode: string },
): Promise<ScenarioResult> {
  const b = store.bounds() ?? { x: 0, y: 0, w: 1000, h: 1000 };
  const start = { x: b.x + b.w * 0.2, y: b.y + b.h * 0.2 };
  let step: (t: number, dt: number) => void;
  const pan = (zoom: number) => {
    camera.set(camera.centeredOn(start.x, start.y, zoom));
    // ~900 screen px/s to the right and slightly down (a brisk drag)
    step = (_t, dt) => camera.panBy(-0.9 * dt, -0.2 * dt);
  };
  switch (name) {
    case "pan@1":
      pan(1);
      break;
    case "pan@0.5":
      pan(0.5);
      break;
    case "pan@0.35":
      pan(0.35);
      break;
    case "pan@0.1":
      pan(0.1);
      break;
    case "zoom-sweep": {
      // 100% -> 5% -> 100% around the board centre, log-linear
      const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      camera.set(camera.centeredOn(c.x, c.y, 1));
      step = (t) => {
        const u = t / ms;
        const tri = u < 0.5 ? u * 2 : 2 - u * 2;
        const zoom = Math.exp(Math.log(0.05) * tri);
        camera.set(camera.centeredOn(c.x, c.y, zoom));
      };
      break;
    }
    case "drag-widget": {
      // move 20 widgets together at zoom 1 (Yjs transaction every frame)
      camera.set(camera.centeredOn(start.x, start.y, 1));
      const ids = store.query(camera.viewport()).filter((w) => w.type !== "frame").slice(0, 20).map((w) => w.id);
      const origin = ids.map((id) => ({ id, x: store.widgets.get(id)!.x, y: store.widgets.get(id)!.y }));
      step = (t) => {
        const dx = Math.sin(t / 300) * 200;
        store.updateMany(origin.map((o) => [o.id, { x: Math.round(o.x + dx), y: o.y }]));
      };
      break;
    }
    default:
      throw new Error(`unknown scenario ${name}`);
  }
  await sleep(600); // let the first mount / image decode settle
  await nextFrame();

  const deltas: number[] = [];
  let maxRendered = 0;
  const t0 = await nextFrame();
  let last = t0;
  while (last - t0 < ms) {
    const now = await nextFrame();
    const dt = now - last;
    deltas.push(dt);
    last = now;
    step!(now - t0, dt);
    maxRendered = Math.max(maxRendered, stats().rendered);
  }
  const sorted = [...deltas].sort((a, b) => a - b);
  const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  return {
    name,
    frames: deltas.length,
    fps: Math.round((1000 / avg) * 10) / 10,
    avgMs: Math.round(avg * 10) / 10,
    p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)]! * 10) / 10,
    maxMs: Math.round(sorted.at(-1)! * 10) / 10,
    over33ms: deltas.filter((d) => d > 33.4).length,
    maxRendered,
  };
}
