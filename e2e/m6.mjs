/**
 * End-to-end check of M6 features in real browsers.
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

// ---- mentions and notifications ----
const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
await owner.api("PUT", "/api/admin/settings", { allowSignup: true });
const { board } = await owner.api("POST", "/api/boards", { title: "企画会議" });
const member = await context("member");
await member.api("POST", "/api/auth/signup", { email: `member-${run}@example.com`, password: "correct horse battery", displayName: "Hanako" });
const inv = await owner.api("POST", `/api/boards/${board.id}/invites`, { role: "editor" });
await member.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);

const O = owner.page;
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
await O.keyboard.press("n");
await O.mouse.click(700, 450);
await O.keyboard.type("日程");
await O.keyboard.press("Escape");
await O.locator(".w-sticky").first().click();
await O.keyboard.press("r");
const box = O.getByLabel("本文");
await box.fill("日程について @Ha");
await O.getByRole("option", { name: "@Hanako" }).click();
await box.press("End");
await box.type("確認お願いします");
await box.press("Control+Enter");
await O.locator(".w-reply .mention", { hasText: "@Hanako" }).waitFor();
ok("an @mention is picked from the board's members");

const M = member.page;
await M.goto(`${URL}/boards`);
await M.getByRole("button", { name: "通知 (未読 1)" }).click();
await M.getByRole("menuitem", { name: /Owner さんが返信であなたをメンションしました/ }).click();
await M.waitForURL(`**/b/${board.id}**`);
await M.locator(".reply-note.flash .mention", { hasText: "@Hanako" }).waitFor();
await shot(M, "m6-1-mention");
await M.locator(".w-reply").first().click();
await M.getByRole("button", { name: "返信する" }).click();
await M.getByLabel("本文").fill("了解しました");
await M.getByLabel("本文").press("Control+Enter");
ok("the mentioned person is notified, and the notification opens the reply");

await O.getByRole("button", { name: "通知 (未読 1)" }).waitFor({ timeout: 40000 });
await O.getByRole("button", { name: "通知 (未読 1)" }).click();
await O.getByRole("menuitem", { name: /Hanako さんがあなたの返信に返信しました/ }).waitFor();
await O.getByRole("button", { name: "すべて既読にする" }).click();
await O.getByRole("button", { name: "通知", exact: true }).waitFor();
ok("the reply's author is told about the reply and can mark everything read");

// ---- presenter view and watching together ----
const { board: deck } = await owner.api("POST", "/api/boards/from-template", { template: "retro", title: "ふりかえり発表" });
const inv2 = await owner.api("POST", `/api/boards/${deck.id}/invites`, { role: "viewer" });
await member.api("POST", `/api/invites/${inv2.invite.url.split("/invite/")[1]}/accept`);
await O.goto(`${URL}/b/${deck.id}`);
await O.waitForSelector(".status-synced");
// select the first frame (click inside it, away from its stickies) and write its notes
await O.locator(".frame-title", { hasText: "Keep" }).click();
await O.getByLabel("発表者メモ (メンバーだけに見える)").fill("まず良かった点から話す");
await O.getByLabel("発表者メモ (メンバーだけに見える)").blur();
await O.waitForTimeout(300);
await O.keyboard.press("Escape");

await O.getByRole("button", { name: "プレゼン", exact: true }).click();
await O.locator(".present-pos", { hasText: "1 / 3" }).waitFor();
const [pw] = await Promise.all([O.waitForEvent("popup"), O.getByRole("button", { name: "発表者画面を開く" }).click()]);
await pw.getByLabel("発表者メモ").getByText("まず良かった点から話す").waitFor();
await pw.getByText("Problem (困ったこと)").waitFor(); // the next slide
await shot(pw, "m6-2-presenter");
await pw.getByRole("button", { name: "次のスライド" }).click();
await O.locator(".present-pos", { hasText: "2 / 3" }).waitFor();
ok("the presenter window shows the notes and next slide, and drives the slides");

await M.goto(`${URL}/b/${deck.id}`);
await M.getByText("Owner さんが発表しています").waitFor();
await M.getByRole("button", { name: "一緒に見る" }).click();
await M.locator(".present-pos", { hasText: "2 / 3" }).waitFor();
await M.getByText("Owner さんの発表を表示中").waitFor();
await pw.getByRole("button", { name: "次のスライド" }).click();
await M.locator(".present-pos", { hasText: "3 / 3" }).waitFor();
await pw.getByRole("button", { name: "終わる" }).click();
await M.locator(".topbar").waitFor();
await O.locator(".topbar").waitFor();
ok("others can watch together: they follow the presenter's slides and leave when it ends");

// ---- plugin distribution: catalogs are listed with a readable error when unreachable ----
await O.goto(`${URL}/admin`);
await O.getByRole("tab", { name: "プラグイン" }).click();
await O.getByLabel("カタログの URL").fill("https://plugins.invalid/hiroba-catalog.json");
await O.getByRole("button", { name: "カタログを保存" }).click();
await O.locator(".plugin-catalogs .error", { hasText: "plugins.invalid" }).waitFor();
await O.reload();
await O.getByRole("tab", { name: "プラグイン" }).click();
await O.waitForFunction(() => document.querySelector('textarea[aria-label="カタログの URL"]')?.value === "https://plugins.invalid/hiroba-catalog.json");
await shot(O, "m6-3-plugin-catalogs");
ok("the admin keeps a list of plugin catalogs; an unreachable one is reported, not fatal");

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else console.log("all good");
await browser.close();
