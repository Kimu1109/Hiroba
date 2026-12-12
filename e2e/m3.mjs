/**
 * End-to-end check of M3 features in real browsers.
 *
 *   node e2e/m3.mjs [--url http://localhost:3000] [--shots dir]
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

// ---- owner sets up a public-edit board with a guest area ----
const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const { board } = await owner.api("POST", "/api/boards", { title: "みんなの広場" });
const O = owner.page;
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
await O.keyboard.press("f");
await O.mouse.click(700, 450);
await O.locator(".inspector input").first().fill("ゲストのエリア");
await O.getByRole("button", { name: "共有" }).click();
await O.locator(".dialog select").first().selectOption("public-edit");
await O.getByLabel("公開 URL").fill(`plaza-${run}`);
await O.getByRole("button", { name: "公開する" }).click();
await O.getByText("ゲスト (ログインしていない人) にできること").waitFor();
await O.getByLabel("ボードに書き込む").check();
await O.getByRole("button", { name: "選択中のフレームに限定" }).click();
await O.getByText("書き込める場所:").locator("strong", { hasText: "ゲストのエリア" }).waitFor();
await shot(O, "m3-1-guest-policy");
await O.getByRole("dialog", { name: "共有" }).getByRole("button", { name: "閉じる" }).click();
ok("owner opened the board to guests, limited to one frame");

// ---- an anonymous visitor (phone) becomes a guest and writes ----
const visitor = await context("guest", { ...devices["Pixel 7"] });
const G = visitor.page;
await G.goto(`${URL}/s/plaza-${run}`);
await G.locator(".guest-chip").waitFor();
const guestName = (await G.locator(".guest-chip").innerText()).replace("ゲスト: ", "").trim();
await G.locator(".guest-hint", { hasText: "ゲストのエリア" }).waitFor();
await G.getByRole("button", { name: "そこへ移動" }).click();
await G.waitForTimeout(700);
await G.locator(".toolbar button", { hasText: "付箋" }).tap();
const vp = G.viewportSize();
await G.touchscreen.tap(vp.width / 2, vp.height / 2);
await G.locator(".w-sticky textarea").waitFor();
await G.keyboard.type("ゲストより");
await G.touchscreen.tap(30, vp.height * 0.3);
await O.locator(".w-sticky", { hasText: "ゲストより" }).waitFor({ timeout: 5000 });
ok(`an anonymous visitor became guest "${guestName}" and wrote inside the area`);
await shot(G, "m3-2-guest-phone");

// renaming shows up on the owner's screen (server-known name on cursors)
G.on("dialog", (d) => d.accept("ゆうき"));
await G.locator(".guest-chip").click();
await G.locator(".guest-chip", { hasText: "ゆうき" }).waitFor();
await G.touchscreen.tap(vp.width / 2, vp.height / 2 + 120);
await O.locator(".cursor", { hasText: "ゆうき" }).waitFor({ timeout: 5000 });
ok("the guest renamed themselves; others see the new name");

// writing outside the area is refused by the server (client bypass simulated with the store)
const before = await O.locator(".w-sticky").count();
await G.evaluate(() => (location.hash = "#x=-6000&y=-6000&z=1"));
await G.waitForTimeout(500);
await G.locator(".toolbar button", { hasText: "付箋" }).tap();
await G.touchscreen.tap(vp.width / 2, vp.height / 2);
await G.locator(".toast", { hasText: "拒否" }).waitFor({ timeout: 5000 });
await O.waitForTimeout(500);
if ((await O.locator(".w-sticky").count()) !== before) throw new Error("a sticky outside the guest area reached the owner");
ok("a sticky placed outside the guest area was refused by the server");

// ---- moderation ----
// the guest reports the owner's frame
await G.getByRole("button", { name: "そこへ移動" }).tap();
await G.waitForTimeout(700);
await G.getByRole("button", { name: "拡大" }).tap(); // out of the low-zoom canvas view
await G.waitForTimeout(400);
await G.locator(".frame-title", { hasText: "ゲストのエリア" }).tap();
await G.getByRole("button", { name: "通報" }).tap();
await G.locator(".toast", { hasText: "通報しました" }).waitFor();
ok("a guest reported a widget");

O.on("dialog", (d) => d.accept(d.type() === "prompt" ? "荒らし" : undefined));
await O.getByRole("button", { name: "管理" }).click();
const mod = O.getByRole("dialog", { name: "ボードの管理" });
await mod.getByRole("tab", { name: /通報 \(1\)/ }).click();
await mod.getByText("ゆうき").first().waitFor();
await mod.getByRole("button", { name: "対応済み" }).click();
await mod.getByText("未対応の通報はありません").waitFor();
await mod.getByRole("tab", { name: "最近の書き込み" }).click();
const row = mod.locator("li", { hasText: "ゆうき" });
await shot(O, "m3-3-moderation");
await row.getByRole("button", { name: "取り消す" }).click();
await O.locator(".toast", { hasText: "書き込みを取り消しました" }).waitFor();
await O.waitForFunction(() => ![...document.querySelectorAll(".w-sticky")].some((e) => e.textContent?.includes("ゲストより")), null, { timeout: 5000 });
ok("the owner saw the report and reverted everything the guest wrote");

await row.getByRole("button", { name: "締め出す" }).click();
await O.locator(".toast", { hasText: "締め出しました" }).waitFor();
await G.getByText("参加できません").waitFor({ timeout: 8000 });
ok("the owner banned the guest; their page now says they cannot join");
await shot(G, "m3-4-banned");

// ---- embed widget ----
await O.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
await O.evaluate(() => {
  const dt = new DataTransfer();
  dt.setData("text/plain", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42");
  window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
});
await O.locator('.embed-frame iframe[src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42"]').waitFor();
ok("a pasted YouTube link became an embedded player");

await O.keyboard.press("Escape");
await O.keyboard.press("e");
await O.mouse.click(700, 780);
await O.getByLabel("埋め込む URL").fill("https://example.com/some/page");
await O.getByLabel("埋め込む URL").press("Enter");
await O.locator(".embed-card").filter({ hasText: "example.com" }).waitFor();
await shot(O, "m3-5-embed");
ok("an ordinary link is shown as a link card from the server's preview");

// ---- external calendars (the sandbox has no route to iCloud: the dialog must say so plainly) ----
await O.keyboard.press("Escape");
await O.keyboard.press("c");
await O.mouse.click(1150, 450);
await O.keyboard.press("Escape"); // the inspector of the new calendar would cover its own toolbar
await O.getByRole("button", { name: "外部カレンダー" }).click();
const links = O.getByRole("dialog", { name: "外部カレンダー" });
await links.getByRole("button", { name: "iCloud をつなぐ" }).waitFor();
if (await links.getByRole("button", { name: /Google/ }).count()) throw new Error("Google button shown although Google is not configured");
await links.getByRole("button", { name: "iCloud をつなぐ" }).click();
await links.getByLabel("Apple ID (メールアドレス)").fill("someone@icloud.com");
await links.getByLabel("App 用パスワード").fill("abcd-efgh-ijkl-mnop");
await shot(O, "m3-6-calendar-links");
await links.getByRole("button", { name: "ログインしてカレンダーを探す" }).click();
await links.locator(".error").waitFor({ timeout: 30000 });
await links.getByRole("button", { name: "閉じる" }).click();
ok("the calendar widget offers iCloud / CalDAV linking and reports connection problems");

// ---- export, then import as a new board ----
await O.getByRole("button", { name: "管理" }).click();
await O.getByRole("tab", { name: "複製・書き出し" }).click();
const [download] = await Promise.all([O.waitForEvent("download"), O.getByRole("link", { name: ".zip で書き出す" }).click()]);
const zipPath = await download.path();
await O.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
ok("the owner exported the board as a zip");

await O.goto(`${URL}/boards`);
await O.getByLabel("ボードを読み込む").setInputFiles(zipPath);
await O.waitForURL(/\/b\/(?!${board.id})/);
await O.waitForSelector(".status-synced");
await O.locator('.embed-frame iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]').waitFor();
await O.locator(".frame-title", { hasText: "ゲストのエリア" }).waitFor();
ok("importing the zip created a new board with the same content");

// ---- admin screen (the owner is the first user, so an admin) ----
await O.goto(`${URL}/admin`);
await O.locator(".stats dt").getByText("ボード", { exact: true }).waitFor();
await O.getByRole("tab", { name: "ユーザー" }).click();
await O.getByLabel("新しいユーザーのメールアドレス").fill(`staff-${run}@example.com`);
await O.getByLabel("新しいユーザーの表示名").fill("スタッフ");
await O.getByRole("button", { name: "ユーザーを追加" }).click();
const setupUrl = await O.locator(".fresh-invite input").inputValue();
await shot(O, "m3-7-admin");
ok("the admin added a user and got a set-up link");

const staff = await context("staff");
await staff.page.goto(setupUrl);
await staff.page.getByLabel(/新しいパスワード/).fill("staff password 123");
await staff.page.getByRole("button", { name: "設定してログイン" }).click();
await staff.page.waitForURL("**/boards");
ok("the new user set a password through the link and is logged in");

await O.getByLabel("ユーザーを検索").fill("スタッフ");
O.removeAllListeners("dialog");
O.on("dialog", (d) => d.accept());
await O.locator("li", { hasText: "スタッフ" }).getByRole("button", { name: "無効にする" }).click();
await O.locator("li", { hasText: "スタッフ" }).getByText("無効", { exact: true }).waitFor();
await staff.page.reload();
await staff.page.waitForURL("**/login*");
ok("disabling the account logged the user out");

if (errors.length) {
  console.error("browser errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("all good");
await browser.close();
