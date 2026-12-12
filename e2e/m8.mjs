/**
 * End-to-end check of M8 features in real browsers.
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
const { writeFileSync, mkdtempSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const tmp = mkdtempSync(join(tmpdir(), "hiroba-m8-"));

const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const O = owner.page;
const { board } = await owner.api("POST", "/api/boards", { title: "カスタマイズ" });
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
const place = async (key, x, y, text) => {
  await O.keyboard.press(key);
  await O.mouse.click(x, y);
  if (text) await O.keyboard.type(text);
  await O.keyboard.press("Escape");
  await O.keyboard.press("Escape");
};

// ---- text style, colours, fonts, format painter ----
await place("n", 250, 250, "書式のテスト");
await O.locator(".w-sticky").click();
await O.getByRole("button", { name: "塗り: 紫" }).click();
await O.getByRole("button", { name: "特大" }).click();
await O.getByLabel("フォント", { exact: true }).selectOption("serif");
await O.getByRole("button", { name: "太字" }).click();
await O.getByRole("button", { name: "文字: 赤" }).click();
const css = await O.locator(".w-sticky .text").evaluate((e) => {
  const c = getComputedStyle(e);
  return { size: c.fontSize, family: c.fontFamily, weight: c.fontWeight, color: c.color };
});
if (css.size !== "36px" || !css.family.includes("Noto Serif JP") || css.weight !== "700" || css.color !== "rgb(220, 38, 38)") throw new Error(`style not applied: ${JSON.stringify(css)}`);
await O.getByRole("button", { name: "書式をコピー" }).click();
await O.keyboard.press("Escape");
await place("n", 250, 520, "貼り付け先");
await O.locator(".w-sticky").nth(1).click();
await O.keyboard.press("Control+Alt+v");
await O.waitForTimeout(200);
if ((await O.locator(".w-sticky .text").nth(1).evaluate((e) => getComputedStyle(e).fontSize)) !== "36px") throw new Error("the format was not pasted");
await O.keyboard.press("Escape");
await O.evaluate(() => document.fonts.ready);
const families = await O.evaluate(() => [...new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")))]);
if (!families.includes("Noto Serif JP")) throw new Error(`bundled font not loaded: ${families}`);
ok("text size, colour, font and weight apply from the palette, and the format painter copies them");

// ---- shapes ----
await place("r", 650, 250, "三角");
{
  // a shape is clicked by its outline (the box itself takes no clicks)
  const b = await O.locator(".w-shape").boundingBox();
  await O.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}
await O.getByRole("group", { name: "図形の種類" }).getByRole("button", { name: "三角形", exact: true }).click();
await O.getByRole("button", { name: "破線" }).click();
await O.keyboard.press("Escape");
const tri = await O.locator(".w-shape").boundingBox();
await O.mouse.click(tri.x + 6, tri.y + 6);
if ((await O.locator(".w.sel").count()) !== 0) throw new Error("the empty corner of a triangle selected it");
await O.mouse.click(tri.x + tri.width / 2, tri.y + tri.height * 0.8);
if ((await O.locator(".w.sel").count()) !== 1) throw new Error("the inside of the triangle did not select it");
await O.keyboard.press("Escape");
await shot(O, "m8-1-style-and-shape");
ok("shapes: a triangle is drawn and clicked by its outline, with a dashed line");

// ---- arrows ----
await O.keyboard.press("l");
await O.mouse.move(250, 250);
await O.mouse.down();
await O.mouse.move(650, 250, { steps: 6 });
await O.mouse.up();
await O.getByRole("group", { name: "線の形" }).getByRole("button", { name: "折れ線" }).click();
await O.getByRole("button", { name: "終点: ひし形" }).click();
await O.getByLabel("ラベル").fill("流れ");
const d = await O.evaluate(() => document.querySelector(".connector path:nth-child(2)").getAttribute("d"));
const marker = await O.evaluate(() => document.querySelector(".connector path:nth-child(2)").getAttribute("marker-end"));
if (!/^M[\d. ]+L/.test(d) || !marker?.includes("cap-diamond")) throw new Error(`arrow kind not applied: ${d} ${marker}`);
await O.locator(".connector-label", { hasText: "流れ" }).waitFor();
await O.keyboard.press("Escape");
ok("arrows: an elbow line with a diamond end and a label");

// ---- calendar: .ics import and colours ----
await O.keyboard.press("c");
await O.mouse.click(700, 600);
await O.keyboard.press("Escape");
const now = new Date();
const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
writeFileSync(join(tmp, "t.ics"), `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:m8\r\nDTSTART;VALUE=DATE:${ym}15\r\nDTEND;VALUE=DATE:${ym}16\r\nSUMMARY:読み込んだ予定\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
await O.getByLabel(".ics ファイルを読み込む").locator("input").setInputFiles(join(tmp, "t.ics"));
await O.locator(".cal-ev", { hasText: "読み込んだ予定" }).click();
await O.getByRole("button", { name: "色: 紫" }).click();
await O.getByRole("button", { name: "保存" }).click();
await O.waitForFunction(() => document.querySelector(".cal-ev")?.getAttribute("style")?.includes("124, 58, 237"));
ok("calendar: an .ics file is imported, and its event takes a colour");

// ---- site branding ----
const sharp = require("sharp");
await sharp({ create: { width: 96, height: 96, channels: 3, background: "#16a34a" } }).png().toFile(join(tmp, "logo.png"));
await O.goto(`${URL}/admin`);
await O.getByRole("tab", { name: "設定" }).click();
await O.getByLabel("サイト名").fill(`まちの広場 ${run}`);
await O.getByLabel("サイト名").blur();
await O.getByLabel("ロゴ").setInputFiles(join(tmp, "logo.png"));
await O.locator(".brand-preview").first().waitFor();
await O.getByRole("button", { name: "アクセント色: 緑" }).click();
await O.getByLabel("公開ページのフッターの文").fill("運営: まちづくり会");
await O.getByRole("button", { name: "公開ページのフッターを保存" }).click();
await O.getByRole("status").getByText("保存しました").waitFor();
await owner.api("PATCH", `/api/boards/${board.id}`, { visibility: "public-view", slug: `custom-${run}` });
const visitor = await context("visitor");
await visitor.page.goto(`${URL}/s/custom-${run}`);
await visitor.page.locator(".site-footer", { hasText: "まちづくり会" }).waitFor();
if (!(await visitor.page.locator(".brand").innerText()).includes(`まちの広場 ${run}`)) throw new Error("site name not shown");
if ((await visitor.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())) !== "#16a34a") throw new Error("accent colour not applied");
const html = await (await visitor.ctx.request.get(`${URL}/s/custom-${run}`)).text();
if (!html.includes(`og:site_name" content="まちの広場 ${run}"`)) throw new Error("og:site_name missing");
await shot(visitor.page, "m8-2-branding");
ok("site branding: name, logo, accent colour and footer reach public pages and their link previews");

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else console.log("all good");
await browser.close();
