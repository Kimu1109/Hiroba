/**
 * End-to-end smoke test of the M1 flow in real browsers.
 *
 *   Start a server with an empty database (ALLOW_SIGNUP left off), then:
 *   node e2e/smoke.mjs [--url http://localhost:3000] [--shots dir]
 *
 * 1. the first visitor creates the admin account, a board, a sticky and an image
 * 2. they invite a second user, who signs up through the invite (signup is
 *    otherwise closed) and joins from a phone (Pixel 7 emulation)
 * 3. both edit and see each other's changes
 * 4. link sharing lets an anonymous visitor view, read-only
 * 5. removing the member takes their access away immediately
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright"); // not a dependency: use the machine's Playwright
const sharp = require("sharp");

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const URL = arg("url", "http://localhost:3000");
const SHOTS = arg("shots", "");
// https://localhost from `docker compose` uses Caddy's local CA
const insecure = /^https:\/\/localhost(:|\/|$)/.test(URL) ? { ignoreHTTPSErrors: true } : {};
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let step = 0;
const ok = (msg) => console.log(`✓ ${++step}. ${msg}`);
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const shot = async (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const browser = await chromium.launch();
const errors = [];
const watch = (page, who) => {
  page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|Failed to load resource/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
};

// ---- 1. owner on a desktop ----
const ownerCtx = await browser.newContext({ ...insecure, viewport: { width: 1280, height: 800 } });
const owner = await ownerCtx.newPage();
watch(owner, "owner");
await owner.goto(URL);
await owner.waitForURL("**/signup");
await owner.getByLabel("表示名").fill("Alice");
await owner.getByLabel("メールアドレス").fill("alice@example.com");
await owner.getByLabel(/パスワード/).fill("correct horse battery");
await owner.getByRole("button", { name: "作成してはじめる" }).click();
await owner.waitForURL("**/boards");
ok("first visitor created the admin account");

await owner.getByRole("button", { name: "新しいボード" }).click();
await owner.getByRole("dialog", { name: "新しいボード" }).getByRole("button", { name: /空のボード/ }).click();
await owner.waitForURL("**/b/*");
const boardUrl = owner.url().split("#")[0];
await owner.waitForSelector(".status-synced");
const title = owner.getByLabel("ボード名");
await title.fill("M1 企画ボード");
await title.press("Enter");
await owner.keyboard.press("n");
await owner.mouse.click(420, 380);
await owner.keyboard.type("最初の付箋");
await owner.mouse.click(1000, 700);
ok("created a board, renamed it and added a sticky");

// rich text: markdown shortcuts and Ctrl+B in a text widget
await owner.keyboard.press("t");
await owner.mouse.click(420, 620);
await owner.locator(".rich-edit .tiptap.ProseMirror-focused").waitFor();
await owner.keyboard.type("# 見出し");
await owner.keyboard.press("Enter");
await owner.keyboard.type("本文と");
await owner.keyboard.press("Control+b");
await owner.keyboard.type("太字");
await owner.keyboard.press("Escape");
await owner.locator(".w-text h1", { hasText: "見出し" }).waitFor();
await owner.locator(".w-text strong", { hasText: "太字" }).waitFor();
ok("wrote rich text (heading via '# ', bold via Ctrl+B)");

const photo = await sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 90, g: 150, b: 220 } } })
  .jpeg()
  .withMetadata({ exif: { IFD0: { Artist: "e2e" } } })
  .toBuffer();
await owner.locator('input[type="file"]').setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: photo });
const img = owner.locator(".w-image img");
await img.waitFor();
await owner.waitForFunction(() => document.querySelector(".w-image img")?.complete && document.querySelector(".w-image img").naturalWidth > 0);
ok(`uploaded an image (${await img.getAttribute("src")})`);
await shot(owner, "1-owner");

await owner.getByRole("button", { name: "共有" }).click();
await owner.getByRole("button", { name: "編集者として招待" }).click();
const inviteUrl = await owner.locator(".fresh-invite input").inputValue();
if (!inviteUrl.includes("/invite/")) fail("no invite url");
await shot(owner, "2-share");
await owner.getByRole("button", { name: "閉じる" }).click();
ok("created an editor invite link");

// ---- 2. bob on a phone ----
const bobCtx = await browser.newContext({ ...insecure, ...devices["Pixel 7"] });
const bob = await bobCtx.newPage();
watch(bob, "bob");
await bob.goto(inviteUrl);
await bob.getByText("M1 企画ボード").waitFor();
await bob.getByText("アカウントを作成して参加").click();
await bob.getByLabel("表示名").fill("Bob");
await bob.getByLabel("メールアドレス").fill("bob@example.com");
await bob.getByLabel(/パスワード/).fill("correct horse battery");
await bob.getByRole("button", { name: "作成してはじめる" }).click();
await bob.waitForURL("**/invite/*");
await bob.getByRole("button", { name: "参加する" }).click();
await bob.waitForURL("**/b/*");
await bob.waitForSelector(".status-synced, .w-sticky");
await bob.locator(".w-sticky", { hasText: "最初の付箋" }).waitFor();
await bob.locator(".w-image img").waitFor();
ok("second user signed up from the invite on a phone and sees the board");

// bob adds a sticky with the phone toolbar
await bob.locator(".toolbar button", { hasText: "付箋" }).tap();
const vp = bob.viewportSize();
await bob.touchscreen.tap(vp.width * 0.5, vp.height * 0.3);
await bob.keyboard.type("スマホから");
await bob.touchscreen.tap(vp.width * 0.2, vp.height * 0.15);
await owner.locator(".w-sticky", { hasText: "スマホから" }).waitFor({ timeout: 5000 });
ok("phone user's sticky appeared on the desktop");

// bob sees the formatting and edits the owner's text widget (double tap)
await bob.locator(".w-text h1", { hasText: "見出し" }).waitFor();
// bring the text widget into view (the board opens showing all of its content)
const textId = await bob.locator(".w-text").getAttribute("data-wid");
await bob.evaluate((id) => (location.hash = `#w=${id}`), textId);
await bob.waitForTimeout(700);
const textBox = await bob.locator(".w-text").boundingBox();
await bob.touchscreen.tap(textBox.x + 20, textBox.y + textBox.height - 10);
await bob.waitForTimeout(80);
await bob.touchscreen.tap(textBox.x + 20, textBox.y + textBox.height - 10);
await bob.locator(".rich-edit .tiptap.ProseMirror-focused").waitFor();
await bob.keyboard.press("Control+End");
await bob.keyboard.type("（追記）");
await owner.locator(".w-text", { hasText: "（追記）" }).waitFor({ timeout: 5000 });
await bob.keyboard.press("Escape");
ok("another member edited the rich text from the phone; the desktop sees it");
// the overflow menu holds the other tools
await bob.locator(".toolbar button", { hasText: "その他" }).tap();
await bob.locator(".more-sheet").getByText("フレーム").waitFor();
await shot(bob, "3-phone-more");
await bob.locator(".toolbar button", { hasText: "その他" }).tap();
await shot(bob, "4-phone");

// ---- 3. anonymous visitor ----
const anonCtx = await browser.newContext({ ...insecure, viewport: { width: 1024, height: 700 } });
const anon = await anonCtx.newPage();
watch(anon, "anon");
await anon.goto(boardUrl);
await anon.getByText("このボードは見つからないか、アクセス権がありません").waitFor();
ok("a private board is hidden from anonymous visitors");
await owner.getByRole("button", { name: "共有" }).click();
await owner.locator(".dialog select").first().selectOption("link");
await owner.getByRole("button", { name: "閉じる" }).click();
await anon.reload();
await anon.locator(".w-sticky", { hasText: "最初の付箋" }).waitFor();
if (await anon.locator(".toolbar").count()) fail("anonymous viewer got a toolbar");
await shot(anon, "5-anon");
ok("with link sharing an anonymous visitor can view, read-only");

// ---- 4. removing bob takes effect immediately ----
await owner.getByRole("button", { name: "共有" }).click();
const bobRow = owner.locator(".dialog .list li", { hasText: "Bob" });
await bobRow.getByRole("button", { name: "外す" }).click();
await owner.getByRole("button", { name: "閉じる" }).click();
// link sharing is on, so bob drops to viewer: the toolbar disappears
await bob.waitForFunction(() => !document.querySelector(".toolbar"), null, { timeout: 5000 });
ok("removed member was downgraded to a viewer immediately");

if (errors.length) fail(`browser errors:\n${errors.join("\n")}`);
console.log("all good");
await browser.close();
