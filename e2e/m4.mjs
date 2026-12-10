/**
 * End-to-end check of M4 features in real browsers.
 *
 *   node e2e/m4.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Needs a server whose first account it can create (fresh database) or one with
 * ALLOW_SIGNUP=true.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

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
const { board } = await owner.api("POST", "/api/boards", { title: "発表資料" });
const O = owner.page;
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");

// ---- presentation: three frames, reordered, then presented ----
for (let i = 0; i < 6; i++) await O.keyboard.press("-"); // zoom out so three frames fit side by side
for (const [title, x] of [["はじめに", 350], ["まとめ", 1050], ["本題", 700]]) {
  await O.keyboard.press("f");
  await O.mouse.click(x, 450);
  await O.locator(".inspector input").first().fill(title);
  await O.keyboard.press("Escape");
}
await O.getByRole("button", { name: "目次" }).click();
const toc = O.getByRole("navigation", { name: "目次" });
await toc.locator(".toc-jump").nth(2).waitFor();
// reading order is はじめに, 本題, まとめ (left to right); make it はじめに, まとめ, 本題 then back
await toc.getByRole("button", { name: "「本題」を下へ" }).click();
await O.waitForFunction(() => [...document.querySelectorAll(".toc-jump")].map((b) => b.textContent).join(",") === "はじめに,まとめ,本題");
await toc.getByRole("button", { name: "置いた位置の順に戻す" }).click();
await O.waitForFunction(() => [...document.querySelectorAll(".toc-jump")].map((b) => b.textContent).join(",") === "はじめに,本題,まとめ");
ok("frames can be put in a presentation order and back to reading order");

await O.getByRole("button", { name: "プレゼン", exact: true }).click();
await O.locator(".present-pos", { hasText: "1 / 3" }).waitFor();
await O.waitForFunction(() => location.hash === "#slide=1");
if (await O.locator(".topbar").isVisible()) throw new Error("editor chrome still visible while presenting");
await O.keyboard.press("ArrowRight");
await O.locator(".present-pos", { hasText: "2 / 3本題" }).waitFor();
await O.keyboard.press("End");
await O.locator(".present-pos", { hasText: "3 / 3まとめ" }).waitFor();
await O.waitForTimeout(600);
await shot(O, "m4-1-present");
await O.keyboard.press("Escape");
await O.locator(".topbar").waitFor();
ok("presentation mode shows one frame at a time and follows the keyboard");

// a #slide link opens straight into the presentation (visitor on a phone, swiping)
await owner.api("PATCH", `/api/boards/${board.id}`, { visibility: "link" });
const viewer = await context("viewer", { ...devices["Pixel 7"] });
await viewer.page.goto(`${URL}/b/${board.id}#slide=2`);
await viewer.page.locator(".present-pos", { hasText: "2 / 3" }).waitFor();
const vp = viewer.page.viewportSize();
await viewer.page.evaluate(({ w, h }) => {
  const fire = (type, x) => window.dispatchEvent(new PointerEvent(type, { pointerType: "touch", isPrimary: true, clientX: x, clientY: h / 2, bubbles: true }));
  fire("pointerdown", w * 0.8);
  fire("pointerup", w * 0.2);
}, { w: vp.width, h: vp.height });
await viewer.page.locator(".present-pos", { hasText: "3 / 3" }).waitFor();
ok("a #slide link opens the presentation, and a swipe moves to the next slide");

// ---- templates: a new board from a built-in template, a duplicate, a shared template ----
await O.goto(`${URL}/boards`);
await O.getByRole("button", { name: "新しいボード" }).click();
await O.getByRole("dialog", { name: "新しいボード" }).getByRole("button", { name: /かんばん/ }).click();
await O.waitForURL(/\/b\//);
await O.waitForSelector(".status-synced");
for (const t of ["やること", "進行中", "完了"]) await O.locator(".frame-title", { hasText: t }).waitFor();
await shot(O, "m4-2-kanban");
ok("a board made from the kanban template has its three columns");

const kanbanUrl = O.url().split("#")[0];
await O.getByRole("button", { name: "管理" }).click();
await O.getByRole("tab", { name: "複製・書き出し" }).click();
await O.getByLabel("このサーバーの全員にテンプレートとして公開する").check();
await O.getByLabel("説明").fill("チームのかんばん");
await O.getByLabel("説明").blur();
await O.getByRole("button", { name: "このボードを複製" }).click();
await O.waitForURL((u) => u.href.split("#")[0] !== kanbanUrl);
await O.waitForFunction(() => document.querySelector(".board-title-input")?.value === "かんばん のコピー");
await O.locator(".frame-title", { hasText: "進行中" }).waitFor();
ok("the board can be duplicated, and offered to everyone as a template");

const member = await context("member");
await member.api("POST", "/api/auth/signup", { email: `member-${run}@example.com`, password: "correct horse battery", displayName: "Member" }).catch(async () => {
  // signup closed: let the owner (admin) open it for this run
  await owner.api("PUT", "/api/admin/settings", { allowSignup: true });
  await member.api("POST", "/api/auth/signup", { email: `member-${run}@example.com`, password: "correct horse battery", displayName: "Member" });
});
await member.page.goto(`${URL}/boards`);
await member.page.getByRole("button", { name: "新しいボード" }).click();
await member.page.getByRole("button", { name: /チームのかんばん/ }).click();
await member.page.waitForURL(/\/b\//);
await member.page.locator(".frame-title", { hasText: "完了" }).waitFor();
ok("another person starts a board from the shared template");

// ---- comments: pin, unread badge for someone else, reply in real time, resolve ----
const { board: cb } = await owner.api("POST", "/api/boards", { title: "レビュー" });
const inv = await owner.api("POST", `/api/boards/${cb.id}/invites`, { role: "viewer" });
await member.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);
await O.goto(`${URL}/b/${cb.id}`);
await O.waitForSelector(".status-synced");
await O.keyboard.press("n");
await O.mouse.click(700, 450);
await O.keyboard.type("見出しの案");
await O.mouse.click(200, 800);
await O.getByRole("button", { name: "コメント", exact: true }).click();
await O.getByRole("button", { name: "コメントを付ける" }).click();
await O.mouse.click(720, 440); // on the sticky
await O.getByLabel("コメントを書く").fill("もう少し短くできますか？");
await O.getByLabel("コメントを書く").press("Enter");
await O.locator(".comment-pin", { hasText: "1" }).waitFor();
ok("a comment is pinned to a sticky");

const M = member.page;
await M.goto(`${URL}/b/${cb.id}`);
await M.getByRole("button", { name: "コメント (未読 1)" }).click();
await M.locator(".comments-threads button", { hasText: "もう少し短く" }).click();
await M.getByLabel("返信").fill("「案」だけにします");
await M.getByLabel("返信").press("Enter");
await O.locator(".comment-pin", { hasText: "2" }).waitFor();
await shot(M, "m4-3-comments");
ok("another member sees it as unread, replies, and the owner sees the reply at once");

// moving the sticky moves the pin with it
const before = await O.locator(".comment-pin").boundingBox();
await O.getByRole("button", { name: "コメント", exact: true }).click(); // close comments to select and drag
await O.mouse.move(700, 470);
await O.mouse.down();
await O.mouse.move(900, 470, { steps: 5 });
await O.mouse.up();
await O.getByRole("button", { name: "コメント", exact: true }).click();
const after = await O.locator(".comment-pin").boundingBox();
if (Math.abs(after.x - before.x - 200) > 8) throw new Error(`pin did not follow the sticky: ${before.x} → ${after.x}`);
await O.locator(".comments-threads button", { hasText: "もう少し短く" }).click();
await O.getByRole("button", { name: "解決済みにする" }).click();
await O.locator(".comment-pin").waitFor({ state: "detached" });
ok("the pin follows the sticky when it moves, and resolving hides it");

// ---- draft mode: visitors see the published version until the editor publishes ----
const { board: db } = await owner.api("POST", "/api/boards", { title: "お知らせページ" });
await owner.api("PATCH", `/api/boards/${db.id}`, { visibility: "public-view", slug: `news-${run}` });
await O.goto(`${URL}/b/${db.id}`);
await O.waitForSelector(".status-synced");
await O.keyboard.press("n");
await O.mouse.click(700, 450);
await O.keyboard.type("第1報");
await O.mouse.click(200, 800);
await O.getByRole("button", { name: "共有" }).click();
await O.getByLabel("下書き: 「公開する」を押したときの状態だけが見える").check();
await O.getByText(/に公開した版を表示中/).waitFor();
await O.getByRole("dialog", { name: "共有" }).getByRole("button", { name: "閉じる" }).click();

const visitor = await context("visitor", { viewport: { width: 1200, height: 800 } });
const V = visitor.page;
await V.goto(`${URL}/s/news-${run}`);
await V.locator(".w-sticky", { hasText: "第1報" }).waitFor();
// the owner adds something: the page does not show it yet
await O.keyboard.press("n");
await O.mouse.click(1000, 450);
await O.keyboard.type("第2報 (下書き)");
await O.mouse.click(200, 800);
await O.getByRole("button", { name: "公開する" }).waitFor();
await V.reload();
await V.locator(".w-sticky", { hasText: "第1報" }).waitFor();
if (await V.locator(".w-sticky", { hasText: "第2報" }).count()) throw new Error("visitor saw a draft");
await O.getByRole("button", { name: "公開する" }).click();
await O.getByRole("button", { name: "公開済み" }).waitFor();
await V.reload();
await V.locator(".w-sticky", { hasText: "第2報" }).waitFor();
await shot(V, "m4-4-published");
ok("in draft mode visitors see the published version until the editor publishes");

// ---- static site export: download, unpack, open the page offline ----
await O.goto(`${URL}/boards`);
await O.getByRole("button", { name: "新しいボード" }).click();
await O.getByRole("dialog", { name: "新しいボード" }).getByRole("button", { name: /イベント告知サイト/ }).click();
await O.waitForURL(/\/b\//);
await O.waitForSelector(".status-synced");
await O.getByRole("button", { name: "管理" }).click();
await O.getByRole("tab", { name: "複製・書き出し" }).click();
const [site] = await Promise.all([O.waitForEvent("download"), O.getByRole("link", { name: "静的サイトとして書き出す (.zip)" }).click()]);
const { unzipSync } = require("fflate");
const { readFileSync, writeFileSync, mkdtempSync, mkdirSync: mk } = require("node:fs");
const dir = mkdtempSync(`${require("node:os").tmpdir()}/hiroba-site-`);
for (const [name, data] of Object.entries(unzipSync(readFileSync(await site.path())))) {
  mk(require("node:path").dirname(`${dir}/${name}`), { recursive: true });
  writeFileSync(`${dir}/${name}`, data);
}
const S = (await context("static", { viewport: { width: 900, height: 900 } })).page;
await S.goto(`file://${dir}/index.html`);
await S.getByRole("heading", { name: "イベント名" }).waitFor();
await S.getByRole("link", { name: "詳細を見る" }).click();
await S.waitForFunction(() => location.hash.startsWith("#s-"));
await shot(S, "m4-5-static");
ok("the board exports as a static site that works offline, with jump buttons as links");

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else console.log("all good");
await browser.close();
