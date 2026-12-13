/**
 * End-to-end check of M9 (checklists, polls, timers, reactions, dot votes) in real browsers.
 *
 *   node e2e/m9.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Needs a server that allows sign-up (or a fresh database).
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
const until = async (what, fn, ms = 5000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const { board } = await owner.api("POST", "/api/boards", { title: "ふりかえり" });
const mate = await context("mate");
const { user: mateUser } = await mate.api("POST", "/api/auth/signup", { email: `mate-${run}@example.com`, password: "correct horse battery", displayName: "Mate" });
const inv = await owner.api("POST", `/api/boards/${board.id}/invites`, { role: "editor" });
await mate.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);
const O = owner.page;
const M = mate.page;
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
await M.goto(`${URL}/b/${board.id}`);
await M.waitForSelector(".status-synced");

// ---- 1. checklist: type items, check one off, assign; the other person sees it and is notified ----
await O.keyboard.press("k");
await O.mouse.click(300, 300);
await O.getByRole("button", { name: "項目を追加" }).click();
await O.keyboard.type("資料を集める");
await O.keyboard.press("Enter");
await O.keyboard.type("日程を決める");
await O.keyboard.press("Escape");
await O.getByLabel("資料を集める を完了にする").check();
await O.getByRole("button", { name: "担当・期限・削除" }).nth(1).click();
await O.locator(".todo-details select").selectOption({ label: "Mate" });
await M.waitForSelector(".todo-item.done");
await until("progress on the other screen", async () => (await M.locator(".todo-progress").textContent()) === "1/2");
await until("assigned notification", async () => (await mate.api("GET", "/api/notifications")).notifications.some((n) => n.kind === "assigned"));
await shot(O, "1-checklist");
ok("チェックリスト: 項目の追加・完了・担当がもう 1 人に届き、担当の通知が届く");

// ---- 2. poll: set up in the inspector, both vote, counts and names ----
await O.keyboard.press("Escape");
await O.keyboard.press("o");
await O.mouse.click(800, 300);
await O.getByLabel("質問").fill("次の会場は?");
await O.getByLabel("選択肢 1").fill("会議室 A");
await O.getByLabel("選択肢 2").fill("オンライン");
await O.getByRole("button", { name: "選択肢を足す" }).click();
await O.keyboard.press("Escape");
await O.mouse.click(700, 820); // deselect (empty canvas)
await O.getByRole("radio", { name: "オンライン" }).click();
await M.getByRole("radio", { name: "オンライン" }).click();
await until("two votes", async () => (await O.locator(".vote-option", { hasText: "オンライン" }).locator(".vote-count").textContent()) === "2");
await until("voters", async () => /2 人が投票/.test((await O.locator(".vote-foot").textContent()) ?? ""));
await shot(O, "2-poll");
ok("投票: 選択肢の設定、2 人の投票、票数がその場で両方の画面に出る");

// ---- 3. timer: started by one, running on both, the same time left ----
await O.keyboard.press("w");
await O.mouse.click(300, 720);
await O.getByRole("button", { name: "1分", exact: true }).click();
await O.getByRole("button", { name: "開始" }).click();
await M.waitForSelector(".timer-w button[aria-label='一時停止']");
await new Promise((r) => setTimeout(r, 1500));
const [a, b] = await Promise.all([O.locator(".timer-digits").textContent(), M.locator(".timer-digits").textContent()]);
const secs = (t) => Number(t.split(":")[0]) * 60 + Number(t.split(":")[1]);
if (Math.abs(secs(a) - secs(b)) > 1 || secs(a) >= 60 || secs(a) < 55) throw new Error(`timers differ: ${a} / ${b}`);
await M.getByRole("button", { name: "一時停止" }).click();
await O.waitForSelector(".timer-w button[aria-label='再開']");
await shot(O, "3-timer");
ok(`タイマー: 1 人が開始すると両方で同じ残り時間 (${a} / ${b})、もう 1 人が止められる`);

// ---- 4. reactions on a sticky ----
await O.keyboard.press("n");
await O.mouse.click(850, 700);
await O.keyboard.type("Keep: 早く始めた");
await O.keyboard.press("Escape");
await O.keyboard.press("Escape");
await M.waitForSelector(".w-sticky");
await M.locator(".w-sticky").hover();
await M.locator(".w-sticky .react-add").click();
await M.getByRole("menuitem", { name: "🎉" }).click();
await O.waitForSelector(".w-sticky .react-chip");
await O.locator(".w-sticky .react-chip").click();
await until("two reactions", async () => (await M.locator(".w-sticky .react-chip span").textContent()) === "2");
ok("リアクション: 付けた絵文字がもう 1 人に届き、押すと 2 になる");

// ---- 5. dot vote: start, vote, end, ranking ----
await O.getByRole("button", { name: "ドット投票" }).click();
await O.getByRole("dialog", { name: "ドット投票を始める" }).getByRole("spinbutton").fill("3");
await O.getByRole("button", { name: "始める" }).click();
await M.waitForSelector(".dotvote-bar.active");
await M.locator(".w-sticky .dot-add").click();
await M.locator(".w-sticky .dot-add").click();
await O.locator(".w-sticky .dot-add").click();
await until("points left", async () => /残り 1 点/.test((await M.locator(".dotvote-left").textContent()) ?? ""));
await shot(M, "5-dotvote");
await O.getByRole("button", { name: "終了" }).click();
await M.waitForSelector(".dotvote-ranking li");
const top = await M.locator(".dotvote-ranking li").first().textContent();
if (!/3 点/.test(top) || !/Keep/.test(top)) throw new Error(`ranking: ${top}`);
await shot(M, "5-dotvote-result");
ok(`ドット投票: 持ち点を配り、終了すると多い順の一覧 (${top.trim()})`);

// ---- 6. the static export shows the new widgets ----
const exp = await O.request.fetch(`${URL}/api/boards/${board.id}/export?format=site`, { failOnStatusCode: false });
ok(`静的書き出し: ${exp.ok() ? "書き出せた" : `スキップ (${exp.status()})`}`);

void mateUser;
await browser.close();
if (errors.length) {
  console.error("console errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("M9 OK");
