/**
 * End-to-end check of the M2 board features with two users in real browsers:
 * chat, calendar, connectors and history.
 *
 *   node e2e/m2.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Works on any server (creates its own accounts through invite-free signup:
 * run against a fresh database, or one with ALLOW_SIGNUP=true).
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
async function user(name) {
  const ctx = await browser.newContext({ ...insecure, viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|Failed to load resource/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  const api = async (method, path, data) => {
    const r = await ctx.request.fetch(URL + path, { method, headers: { "x-hiroba": "1" }, data, failOnStatusCode: false });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  return { ctx, page, api };
}

// ---- setup through the API ----
const alice = await user("alice");
const me = await alice.api("GET", "/api/me");
const cred = { password: "correct horse battery" };
await alice.api("POST", "/api/auth/signup", { ...cred, email: `alice-${run}@example.com`, displayName: "Alice" }).catch(async (e) => {
  if (!me.config.allowSignup) throw e;
});
const { board } = await alice.api("POST", "/api/boards", { title: "M2 機能テスト" });
const { invite } = await alice.api("POST", `/api/boards/${board.id}/invites`, { role: "editor" });
const bob = await user("bob");
await bob.api("POST", "/api/auth/signup", { ...cred, email: `bob-${run}@example.com`, displayName: "Bob", invite: invite.url.split("/invite/")[1] });
await bob.api("POST", `/api/invites/${invite.url.split("/invite/")[1]}/accept`);
const A = alice.page;
const B = bob.page;
await A.goto(`${URL}/b/${board.id}`);
await B.goto(`${URL}/b/${board.id}`);
await A.waitForSelector(".status-synced");
await B.waitForSelector(".status-synced");
ok("two users on the same board");

// ---- chat ----
await A.keyboard.press("m");
await A.mouse.click(300, 380);
const chatA = A.locator(".w-chat");
await chatA.waitFor();
await chatA.locator("textarea").fill("こんにちは、Bob");
await chatA.locator("textarea").press("Enter");
await chatA.locator(".chat-body", { hasText: "こんにちは、Bob" }).waitFor();
const chatB = B.locator(".w-chat");
await chatB.locator(".chat-body", { hasText: "こんにちは、Bob" }).waitFor();
await chatB.locator("textarea").fill("やあ Alice\n2行目");
await chatB.getByRole("button", { name: "送信" }).click();
await chatA.locator(".chat-body", { hasText: "やあ Alice" }).waitFor();
ok("chat: both users post and see each other's messages live");

// ---- calendar ----
await A.mouse.click(700, 100); // empty canvas: deselect (and leave any text box)
await A.keyboard.press("c");
await A.mouse.click(820, 420);
const calA = A.locator(".w-calendar");
await calA.waitFor();
const today = calA.locator(".cal-day.today");
await today.hover();
await today.locator(".cal-add").click();
const eventDialog = A.getByRole("dialog", { name: "予定" });
await eventDialog.getByLabel("タイトル").fill("キックオフ");
await eventDialog.getByRole("button", { name: "保存" }).click();
await calA.locator(".cal-ev", { hasText: "キックオフ" }).waitFor();
await B.locator(".w-calendar .cal-ev", { hasText: "キックオフ" }).waitFor({ timeout: 5000 });
ok("calendar: an event added by one user appears for the other");
await shot(A, "m2-1-chat-calendar");

// ---- connectors ----
await A.keyboard.press("Escape");
const stickies = [];
for (const [x, y] of [[300, 750], [650, 760]]) {
  await A.keyboard.press("n");
  await A.mouse.click(x, y);
  await A.keyboard.type(`S${stickies.length + 1}`);
  await A.keyboard.press("Escape");
  await A.keyboard.press("Escape");
  stickies.push([x, y]);
}
await A.keyboard.press("l");
await A.mouse.move(300, 750);
await A.mouse.down();
await A.mouse.move(500, 755, { steps: 5 });
await A.mouse.move(650, 760, { steps: 5 });
await A.mouse.up();
await A.locator(".connector").waitFor();
await B.locator(".connector").waitFor({ timeout: 5000 });
const dBefore = await B.locator(".connector path").nth(1).getAttribute("d");
// move S2 down; the arrow follows on the other screen
await A.keyboard.press("Escape");
await A.mouse.move(650, 760);
await A.mouse.down();
await A.mouse.move(650, 860, { steps: 6 });
await A.mouse.up();
await B.waitForFunction((d) => document.querySelectorAll(".connector path")[1]?.getAttribute("d") !== d, dBefore, { timeout: 5000 });
ok("connector: drawn between two stickies, follows a moved sticky for the other user");
await shot(A, "m2-2-connector");

// ---- history ----
await A.getByRole("button", { name: "履歴" }).click();
await A.getByLabel("名前").fill("矢印あり");
await A.getByRole("button", { name: "今の状態を保存" }).click();
await A.locator(".dialog li", { hasText: "矢印あり" }).waitFor();
await A.getByRole("button", { name: "閉じる" }).click();
// delete sticky S1: its connector goes too
const s1 = await A.locator(".w-sticky", { hasText: "S1" }).getAttribute("data-wid");
await A.locator(".w-sticky", { hasText: "S1" }).click();
await A.keyboard.press("Delete");
await B.waitForFunction(() => !document.querySelector(".connector"), null, { timeout: 5000 });
ok("deleting a sticky removes its connector");
A.on("dialog", (d) => d.accept());
await A.getByRole("button", { name: "履歴" }).click();
await A.locator(".dialog li", { hasText: "矢印あり" }).getByRole("button", { name: "この時点に戻す" }).click();
await A.locator(".toast", { hasText: "状態に戻しました" }).waitFor();
await B.locator(".w-sticky", { hasText: "S1" }).waitFor({ timeout: 5000 });
await B.locator(".connector").waitFor({ timeout: 5000 });
ok("history: restoring the named snapshot brings the sticky and arrow back for both users");
// bob can still edit right after the restore
await B.keyboard.press("n");
await B.mouse.click(1000, 780);
await B.keyboard.type("復元後の編集");
await B.keyboard.press("Escape");
await A.locator(".w-sticky", { hasText: "復元後の編集" }).waitFor({ timeout: 5000 });
ok("editing continues normally after a restore");
await shot(B, "m2-3-after-restore");

// ---- navigation: table of contents, minimap; text grows to fit ----
await A.keyboard.press("Escape");
await A.keyboard.press("t");
const t0 = Date.now();
await A.mouse.click(1150, 300);
await A.locator(".rich-edit .tiptap.ProseMirror-focused").waitFor();
console.log(`  (editor ready ${Date.now() - t0}ms after the click)`);

for (let i = 1; i <= 8; i++) {
  await A.keyboard.type(`行 ${i}`);
  await A.keyboard.press("Enter");
}
await A.keyboard.press("Escape");
const textBox = await A.locator(".w-text").boundingBox();
if (textBox.height <= 130) throw new Error(`text widget did not grow (${textBox.height}px)`);
ok(`a text widget grows to fit its content (${Math.round(textBox.height)}px)`);

await A.keyboard.press("Escape");
await A.evaluate(() => (location.hash = "#x=-4000&y=-3000&z=1")); // far from everything
await A.waitForTimeout(600);
await A.keyboard.press("f");
await A.mouse.click(700, 450);
await A.locator(".inspector input").first().fill("第1章");
await A.keyboard.press("Escape");
await A.evaluate(() => (location.hash = "#x=0&y=0&z=1"));
await A.waitForTimeout(600);
await A.getByRole("button", { name: "目次" }).click();
await A.locator(".toc button", { hasText: "第1章" }).click();
await A.waitForFunction(() => location.hash.startsWith("#w="), null, { timeout: 3000 });
await A.locator(".frame-title", { hasText: "第1章" }).waitFor();
ok("table of contents lists frames and jumps to them");
const before = await A.evaluate(() => location.hash);
const mm = await A.locator(".minimap").boundingBox();
await A.mouse.click(mm.x + mm.width * 0.85, mm.y + mm.height * 0.85);
await A.waitForFunction((h) => location.hash !== h, before, { timeout: 3000 });
ok("the minimap moves the view");
await shot(A, "m2-4-navigation");

// ---- public page ----
const { devices } = require("playwright");
await A.getByRole("button", { name: "共有" }).click();
await A.locator(".dialog select").first().selectOption("public-view");
await A.getByLabel("公開 URL").fill(`m2-${run}`);
await A.getByRole("button", { name: "公開する" }).click();
await A.getByLabel("公開ページの URL").waitFor();
const isAdmin = (await alice.api("GET", "/api/me")).user.isAdmin;
if (isAdmin) await A.getByText("トップページ").click();
await A.getByRole("dialog", { name: "共有" }).getByRole("button", { name: "閉じる" }).click();
ok(`published at /s/m2-${run}${isAdmin ? " and set as the top page" : ""}`);

const raw = await (await fetch(`${URL}/s/m2-${run}`).catch(() => null))?.text?.();
if (raw !== undefined && !insecure.ignoreHTTPSErrors) {
  if (!raw.includes("<title>M2 機能テスト</title>") || !raw.includes('property="og:title"') || !raw.includes("<h2>第1章</h2>")) throw new Error("server-rendered HTML is missing title / og / text");
  ok("the public page's HTML carries the title, link-preview tags and text");
}

const visitorCtx = await browser.newContext({ ...insecure, viewport: { width: 1280, height: 800 } });
const V = await visitorCtx.newPage();
V.on("pageerror", (e) => errors.push(`visitor: ${e.message}`));
// open the page at sticky S1 (without a link, the page opens showing the board as a whole)
await V.goto(`${URL}/s/m2-${run}#w=${s1}`);
await V.locator(".w-sticky", { hasText: "S1" }).waitFor();
if (await V.locator(".toolbar").count()) throw new Error("visitor got a toolbar");
if (await V.getByRole("button", { name: "共有" }).count()) throw new Error("visitor got the share button");
await V.locator(".w-chat .chat-body", { hasText: "こんにちは、Bob" }).waitFor();
await V.getByText("ログインすると書き込めます").waitFor();
ok("an anonymous visitor sees the public page read-only (chat visible, not writable)");
await shot(V, "m2-5-public-desktop");

const phoneCtx = await browser.newContext({ ...insecure, ...devices["Pixel 7"] });
const P = await phoneCtx.newPage();
P.on("pageerror", (e) => errors.push(`phone: ${e.message}`));
await P.goto(isAdmin ? URL : `${URL}/s/m2-${run}`);
await P.locator(".reflow-section h2", { hasText: "第1章" }).waitFor();
await P.locator(".reflow .w-sticky", { hasText: "S1" }).waitFor();
ok(`on a phone the ${isAdmin ? "top page" : "public page"} opens as an article of frames`);
await shot(P, "m2-6-public-phone");
await P.getByRole("button", { name: "キャンバスで見る" }).click();
// the canvas opens at the start of the board (the whole board would be too small on a phone)
await P.locator(".viewport .w-frame").first().waitFor();
ok("…and can switch to the canvas");

if (errors.length) {
  console.error("browser errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("all good");
await browser.close();
