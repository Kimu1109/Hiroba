/**
 * End-to-end check of M7 features in real browsers.
 *
 *   node e2e/m6.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Needs a fresh database (the first account becomes the admin).
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const URL = arg("url", "http://localhost:3000");
const SHOTS = arg("shots", "");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const insecure = /^https:\/\/localhost/.test(URL) ? { ignoreHTTPSErrors: true } : {};
let step = 0;
const ok = (m) => console.log(`✓ ${++step}. ${m}`);
const shot = (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png` });
const errors = [];
const run = Date.now().toString(36);
const browser = await chromium.launch();

async function context(name, opts = { viewport: { width: 1400, height: 900 } }) {
  const ctx = await browser.newContext({ ...insecure, ...opts });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|Failed to load resource|status of 4\d\d/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  const api = async (method, path, data) => {
    const r = await ctx.request.fetch(URL + path, { method, headers: { "x-hiroba": "1" }, data, failOnStatusCode: false });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  return { ctx, page, api };
}

const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const O = owner.page;

// ---- links between boards ----
const { board: about } = await owner.api("POST", "/api/boards/from-template", { template: "event", title: "イベント紹介" });
await owner.api("PATCH", `/api/boards/${about.id}`, { visibility: "public-view", slug: `about-${run}` });
const { board: home } = await owner.api("POST", "/api/boards", { title: "ホーム" });
await O.goto(`${URL}/b/${home.id}`);
await O.waitForSelector(".status-synced");
await O.keyboard.press("b");
await O.mouse.click(600, 400);
await O.getByRole("button", { name: "別のボード" }).click();
const dlg = O.getByRole("dialog", { name: "別のボードへのリンク" });
await dlg.getByLabel("ボードを検索").fill("イベント");
await dlg.getByRole("option", { name: "イベント紹介" }).click();
await dlg.getByLabel("フレーム「日程」").check();
await shot(O, "m7-1-link-dialog");
await dlg.getByRole("button", { name: "このボードへのリンクにする" }).click();
await O.getByText("ジャンプ先: ボード「イベント紹介」 のフレーム").waitFor();
await O.getByRole("button", { name: "実行" }).click();
await O.waitForURL(`**/b/${about.id}#w=*`);
await O.waitForSelector(".status-synced");
await O.locator(".frame-title", { hasText: "日程" }).waitFor();
ok("a button links to a frame on another board, picked from a list, and opens it");

// the target board lists the board that links to it (once the link is saved)
await O.goBack();
await O.waitForURL(`**/b/${home.id}`);
await O.waitForSelector(".status-synced");
await O.waitForTimeout(11_000); // saving waits for edits to settle (at most 10 s)
await O.goto(`${URL}/b/${about.id}`);
await O.waitForSelector(".status-synced");
await O.getByRole("button", { name: "目次" }).click();
await O.locator(".board-links a", { hasText: "ホーム" }).waitFor();
await shot(O, "m7-2-backlinks");
ok("the linked board shows which boards link to it");

// visitors of public pages move between the pages
await owner.api("PATCH", `/api/boards/${home.id}`, { visibility: "public-view", slug: `home-${run}` });
const visitor = await context("visitor");
const V = visitor.page;
await V.goto(`${URL}/s/home-${run}`);
await V.locator(".w-button, .wbutton").first().click();
await V.waitForURL(`**/s/about-${run}#w=*`);
await V.locator(".frame-title", { hasText: "日程" }).waitFor();
ok("visitors follow the link from one public page to the other's public page");

// a link to a board you cannot open is reported, not followed
const { board: hidden } = await owner.api("POST", "/api/boards", { title: "非公開" });
const doc = await owner.api("GET", `/api/board-links?ids=${hidden.id}`);
if (!doc.links[hidden.id]) throw new Error("owner should see the board");
const v2 = await visitor.api("GET", `/api/board-links?ids=${hidden.id}`);
if (v2.links[hidden.id] !== null) throw new Error("a visitor must not learn about a private board");
ok("links to boards someone cannot open tell them nothing about the board");
// ---- static site to pan and zoom ----
{
  const { unzipSync } = require("fflate");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const r = await owner.ctx.request.get(`${URL}/api/boards/${about.id}/static?layout=canvas`);
  if (!r.ok()) throw new Error(`static export: ${r.status()}`);
  const dir = mkdtempSync(join(tmpdir(), "hiroba-canvas-"));
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(await r.body())))) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), data);
  }
  const viewer = await context("offline viewer");
  const P = viewer.page;
  await P.goto(`file://${join(dir, "index.html")}`);
  const tf = () => P.evaluate(() => document.getElementById("stage").style.transform);
  const scale = async () => Number(/scale\(([\d.]+)\)/.exec(await tf())[1]);
  await P.locator("#stage .w-frame, #stage .inner-frame").first().waitFor();
  const k0 = await scale();
  await P.mouse.move(700, 450);
  await P.mouse.wheel(0, -300);
  await P.waitForTimeout(100);
  if (!((await scale()) > k0)) throw new Error("wheel did not zoom in");
  const before = await tf();
  await P.mouse.move(700, 450);
  await P.mouse.down();
  await P.mouse.move(500, 300, { steps: 5 });
  await P.mouse.up();
  if ((await tf()) === before) throw new Error("drag did not pan");
  await P.getByRole("button", { name: "全体" }).click();
  await P.getByLabel("フレームへ移動").selectOption({ label: "質問" });
  await P.waitForTimeout(500);
  const q = await P.locator(".inner-frame", { hasText: "質問" }).boundingBox();
  if (!q || q.x < 0 || q.x + q.width > 1400 || q.width < 600) throw new Error(`the frame list did not bring 質問 into view: ${JSON.stringify(q)}`);
  await P.getByLabel("フレームへ移動").selectOption({ label: "トップ" });
  await P.waitForTimeout(500);
  await P.locator("a.btn", { hasText: "詳細を見る" }).click();
  await P.waitForTimeout(500);
  if (!/#w=/.test(P.url())) throw new Error("a jump button did not move the view");
  const d = await P.locator(".inner-frame", { hasText: "詳細" }).boundingBox();
  if (!d || d.x < 0 || d.x + d.width > 1400) throw new Error("the jump button did not bring 詳細 into view");
  await shot(P, "m7-3-canvas-export");
  ok("the board exports as a page to pan and zoom (wheel, drag, frame list, jump buttons), working offline");
}

// ---- template distribution: export a template file, add it on the admin page ----
{
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  await O.goto(`${URL}/b/${about.id}`);
  await O.waitForSelector(".status-synced");
  await O.getByRole("button", { name: "管理" }).click();
  await O.getByRole("tab", { name: "複製・書き出し" }).click();
  await O.getByLabel("このサーバーの全員にテンプレートとして公開する").check();
  const [dl] = await Promise.all([O.waitForEvent("download"), O.getByRole("link", { name: "テンプレートのファイルを書き出す (.zip)" }).click()]);
  const file = join(mkdtempSync(join(tmpdir(), "hiroba-template-")), "event.template.zip");
  await dl.saveAs(file);
  await O.keyboard.press("Escape");
  await O.goto(`${URL}/admin`);
  await O.getByRole("tab", { name: "テンプレート" }).click();
  await O.getByLabel("テンプレートのファイルを追加").setInputFiles(file);
  await O.getByRole("status").getByText("「イベント紹介」をテンプレートに追加しました").waitFor();
  await O.getByLabel("テンプレートのカタログの URL").fill("https://templates.invalid/catalog.json");
  await O.getByRole("button", { name: "カタログを保存" }).click();
  await O.locator(".template-catalogs .error", { hasText: "templates.invalid" }).waitFor();
  await shot(O, "m7-4-templates-admin");
  ok("a shared template exports as a file, and an admin adds a template file (catalog errors are shown)");
}

// ---- arrows: what is drawn is what is hit, selected and dragged ----
{
  const { board: ab } = await owner.api("POST", "/api/boards", { title: "矢印" });
  await O.goto(`${URL}/b/${ab.id}`);
  await O.waitForSelector(".status-synced");
  const sticky = async (x, y) => {
    await O.keyboard.press("n");
    await O.mouse.click(x, y);
    await O.keyboard.press("Escape");
    await O.keyboard.press("Escape");
  };
  await sticky(400, 300);
  await sticky(900, 600);
  await sticky(400, 700);
  await O.keyboard.press("l");
  await O.mouse.move(400, 300);
  await O.mouse.down();
  await O.mouse.move(900, 600, { steps: 8 });
  if ((await O.locator(".attach-target").count()) !== 1) throw new Error("the widget the arrow would attach to is not shown");
  const preview = await O.evaluate(() => document.querySelector(".ink-preview path").getAttribute("d"));
  await O.mouse.up();
  const line = () => O.evaluate(() => document.querySelector(".connector path:nth-child(2)").getAttribute("d"));
  if (preview !== (await line())) throw new Error(`preview ${preview} differs from the arrow ${await line()}`);
  // the clickable band around the line is the same width on screen at any zoom
  const band = async () => {
    const L = await O.evaluate(() => document.querySelector(".connector path:nth-child(2)").getBoundingClientRect().toJSON());
    const len = Math.hypot(L.width, L.height);
    const at = (d) => O.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains("connector-hit"), { x: L.x + L.width / 2 - (L.height / len) * d, y: L.y + L.height / 2 + (L.width / len) * d });
    return [await at(5), await at(12)];
  };
  const b1 = await band();
  for (let i = 0; i < 4; i++) await O.keyboard.press("+");
  await O.waitForTimeout(500);
  const b2 = await band();
  await O.keyboard.press("0");
  await O.waitForTimeout(500);
  if (JSON.stringify(b1) !== "[true,false]" || JSON.stringify(b2) !== "[true,false]") throw new Error(`hit band changes with zoom: ${b1} / ${b2}`);
  // drag the arrow's end from one sticky to another
  await O.keyboard.press("Escape");
  const L = await O.evaluate(() => document.querySelector(".connector path:nth-child(2)").getBoundingClientRect().toJSON());
  await O.mouse.click(L.x + L.width / 2, L.y + L.height / 2);
  if ((await O.locator(".handle:not(.conn-end)").count()) !== 0) throw new Error("an arrow should have no resize handle");
  const h = await O.locator('.conn-end[data-conn-end="to"]').boundingBox();
  const third = await O.locator(".w").nth(2).boundingBox();
  await O.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await O.mouse.down();
  await O.mouse.move(third.x + third.width / 2, third.y + third.height / 2, { steps: 6 });
  await O.mouse.up();
  const ends = (await line()).match(/-?[\d.]+/g).map(Number);
  if (Math.abs(ends[3] - third.y) > 2) throw new Error(`the arrow did not move to the third sticky: ${await line()}`);
  await shot(O, "m7-5-arrow");
  ok("arrows: the preview is the arrow made, the click area is the same at any zoom, and an end can be dragged to another widget");
}

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else console.log("all good");
await browser.close();
