/**
 * Rendering benchmark (M0).
 *
 * Opens the built web app in local mode with a generated board, runs each
 * scenario from apps/web/src/scenarios.ts and prints frame statistics.
 *
 *   npm run build -w @hiroba/web && npm start (serves the built app), or npx vite preview in apps/web
 *   node bench/render-bench.mjs [--n 5000] [--url http://localhost:4173] [--out bench/results/render.json]
 *
 * Profiles: desktop 1280x800; "phone" = Pixel 7 emulation + 4x CPU slowdown.
 * Note: headless Chromium in CI has no GPU, so absolute numbers are
 * pessimistic; compare configurations against each other.
 */
import { createRequire } from "node:module";
// Playwright is not a project dependency: use the one installed on the machine.
const { chromium, devices } = createRequire(import.meta.url)("playwright");
import { writeFileSync } from "node:fs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const N = Number(arg("n", 5000));
const URL = arg("url", "http://localhost:4173");
const OUT = arg("out", "bench/results/render.json");
const MS = Number(arg("ms", 4000));

const SCENARIOS = ["pan@1", "pan@0.5", "pan@0.35", "pan@0.1", "zoom-sweep", "drag-widget"];
const CONFIGS = [
  { profile: "desktop", lodz: 0.45 },
  { profile: "desktop", lodz: 0, only: ["pan@0.35", "pan@0.1", "zoom-sweep"] }, // DOM only, for comparison
  { profile: "phone", lodz: 0.45 },
  { profile: "phone", lodz: 0, only: ["pan@0.1", "zoom-sweep"] },
];

const browser = await chromium.launch({ args: ["--disable-gpu-vsync", "--disable-frame-rate-limit"] });
const results = [];
for (const cfg of CONFIGS) {
  const ctxOpts = cfg.profile === "phone" ? { ...devices["Pixel 7"] } : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  if (cfg.profile === "phone") {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  const t0 = Date.now();
  await page.goto(`${URL}/bench?n=${N}&lodz=${cfg.lodz}`);
  await page.waitForFunction((n) => window.__hiroba && window.__hiroba.ready() >= n, N, { timeout: 120_000 });
  const loadMs = Date.now() - t0;
  for (const name of SCENARIOS) {
    if (cfg.only && !cfg.only.includes(name)) continue;
    const r = await page.evaluate(([n, ms]) => window.__hiroba.run(n, ms), [name, MS]);
    const row = { profile: cfg.profile, lod: cfg.lodz > 0 ? `canvas<${cfg.lodz}` : "off", loadMs, ...r };
    results.push(row);
    console.log(
      `${row.profile.padEnd(7)} lod=${row.lod.padEnd(10)} ${name.padEnd(12)} fps=${String(r.fps).padStart(5)} avg=${String(r.avgMs).padStart(5)}ms p95=${String(r.p95Ms).padStart(6)}ms max=${String(r.maxMs).padStart(6)}ms >33ms=${String(r.over33ms).padStart(3)}/${r.frames} dom<=${r.maxRendered}`,
    );
  }
  console.log(`${cfg.profile} lod=${cfg.lodz}: initial load of ${N} widgets ${loadMs}ms`);
  await ctx.close();
}
await browser.close();
writeFileSync(OUT, JSON.stringify({ n: N, date: new Date().toISOString(), results }, null, 2));
console.log(`wrote ${OUT}`);
