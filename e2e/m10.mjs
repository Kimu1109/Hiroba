/**
 * End-to-end check of M10 (settings and dark mode, links in text, the board background and
 * grid snap, the site of linked boards, checklist dragging, the timer's end) in real browsers.
 *
 *   node e2e/m10.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Needs a server that allows sign-up (or a fresh database). Run it against a server without
 * SMTP_URL: email itself is checked by the server tests (apps/server/test/m10.test.ts).
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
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
  const ctx = await browser.newContext({ ...insecure, acceptDownloads: true, ...opts });
  const page = await ctx.newPage();
  const watch = (p) => {
    p.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    p.on("console", (m) => m.type() === "error" && !/WebSocket|Failed to load resource|status of 4\d\d/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  };
  watch(page);
  const api = async (method, path, data) => {
    const r = await ctx.request.fetch(URL + path, { method, headers: { "x-hiroba": "1" }, data, failOnStatusCode: false });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  return { ctx, page, api, watch };
}
const until = async (what, fn, ms = 5000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const widgets = (p) => p.evaluate(() => window.__hiroba.widgets());

const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const { board } = await owner.api("POST", "/api/boards", { title: "入口" });
const { board: next } = await owner.api("POST", "/api/boards", { title: "次のボード" });
await owner.api("PATCH", `/api/boards/${board.id}`, { visibility: "public-view", slug: `start-${run}` });
await owner.api("PATCH", `/api/boards/${next.id}`, { visibility: "public-view", slug: `next-${run}` });
const mate = await context("mate");
await mate.api("POST", "/api/auth/signup", { email: `mate-${run}@example.com`, password: "correct horse battery", displayName: "Mate" });
const inv = await owner.api("POST", `/api/boards/${board.id}/invites`, { role: "editor" });
await mate.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);
const O = owner.page;
const M = mate.page;

// ---- 1. settings: no SMTP means no mail settings and no "forgot password"; dark mode is kept in the account ----
await O.goto(`${URL}/settings`);
await O.getByText("このサーバーではメールを送れません").waitFor();
await O.getByRole("radio", { name: "ダーク" }).click();
await until("dark theme", async () => (await O.evaluate(() => document.documentElement.dataset.theme)) === "dark");
await O.evaluate(() => localStorage.removeItem("hiroba:theme")); // the account remembers it, not only this device
await O.reload();
await until("dark theme after reload", async () => (await O.evaluate(() => document.documentElement.dataset.theme)) === "dark");
await shot(O, "1-settings-dark");
const anon = await context("anon");
await anon.page.goto(`${URL}/login`);
await anon.page.getByRole("button", { name: "ログイン" }).first().waitFor();
if (await anon.page.getByText("パスワードを忘れた").count()) throw new Error("forgot-password link shown without SMTP");
ok("設定: SMTP がなければメールの設定もパスワード再設定も出ない、ダークモードはアカウントに残る");

// ---- 2. the board in dark mode: dark ground, light widgets; URLs in a sticky become links ----
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
await M.goto(`${URL}/b/${board.id}`);
await M.waitForSelector(".status-synced");
await O.keyboard.press("n");
await O.mouse.click(300, 300);
await O.keyboard.type("詳しくは https://example.com/docs を見てください");
await O.keyboard.press("Escape");
await O.keyboard.press("Escape");
await M.locator('.w-sticky a[data-href="https://example.com/docs"]').waitFor();
const vpBg = await O.evaluate(() => getComputedStyle(document.querySelector(".viewport")).backgroundColor);
const stickyBg = await O.locator(".w-sticky").first().evaluate((e) => {
  for (const el of [e, ...e.querySelectorAll("*")]) {
    const c = getComputedStyle(el).backgroundColor;
    if (c !== "rgba(0, 0, 0, 0)") return c;
  }
  return "none";
});
const dark = (c) => c.match(/\d+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) < 200;
if (!dark(vpBg) || dark(stickyBg)) throw new Error(`dark mode colours: ground ${vpBg}, sticky ${stickyBg}`);
await shot(O, "2-dark-board");
ok(`ダークモードのボード: 地は暗く (${vpBg})、付箋はそのまま (${stickyBg})。付箋の URL がリンクになる`);

// ---- 3. the board background: chosen by an editor, seen by everyone ----
await O.getByRole("button", { name: "背景とグリッド" }).click();
const pop = O.getByRole("dialog", { name: "背景とグリッド" });
await pop.getByRole("button", { name: "薄い灰" }).click();
await pop.getByRole("button", { name: "線", exact: true }).click();
await pop.getByRole("spinbutton").fill("40");
await O.getByRole("button", { name: "背景とグリッド" }).click();
await until("background on the other screen", async () =>
  (await M.evaluate(() => getComputedStyle(document.querySelector(".viewport")).backgroundColor)) === "rgb(241, 245, 249)",
);
await until("lines on the other screen", async () => /linear-gradient/.test(await M.evaluate(() => document.querySelector(".viewport").style.backgroundImage)));
await shot(M, "3-background");
ok("背景: 編集者が色・模様・間隔を決めると、もう 1 人の画面も変わる");

// ---- 4. grid snap: new and moved widgets land on the grid (this person only) ----
await O.getByRole("button", { name: "グリッドに合わせる" }).click();
const before = new Set((await widgets(O)).map((w) => w.id));
await O.keyboard.press("n");
await O.mouse.click(533, 547);
await O.keyboard.press("Escape");
await O.keyboard.press("Escape");
const made = (await widgets(O)).find((w) => !before.has(w.id));
if (!made || made.x % 40 || made.y % 40) throw new Error(`not on the grid: ${JSON.stringify(made)}`);
const box = await O.locator(`[data-wid="${made.id}"]`).boundingBox();
await O.mouse.move(box.x + 30, box.y + 10);
await O.mouse.down();
await O.mouse.move(box.x + 60, box.y + 40, { steps: 5 });
await O.mouse.move(box.x + 87, box.y + 73, { steps: 5 });
await O.mouse.up();
const moved = (await widgets(O)).find((w) => w.id === made.id);
if (moved.x % 40 || moved.y % 40 || (moved.x === made.x && moved.y === made.y)) throw new Error(`moved off the grid: ${JSON.stringify(moved)}`);
if (await M.evaluate(() => localStorage.getItem("hiroba:snap")) === "1") throw new Error("snap is not per person");
await O.mouse.click(700, 820);
ok(`グリッドへの吸着: 作った付箋 (${made.x}, ${made.y}) と動かした付箋 (${moved.x}, ${moved.y}) が 40px の格子に乗る`);

// ---- 5. a board link in rich text: shows as a link, opens the board, counts as a backlink ----
await O.keyboard.press("t");
await O.mouse.click(300, 620);
await O.locator(".rich-edit .tiptap.ProseMirror-focused").waitFor();
await O.keyboard.type("次はこちら");
await O.keyboard.press("Control+a");
O.once("dialog", (d) => d.accept(`${URL}/b/${next.id}`));
await O.getByRole("button", { name: "リンク", exact: true }).click();
await O.keyboard.press("Escape");
await M.locator(".w-text a.text-board-link", { hasText: "次はこちら" }).waitFor();
const href = await M.locator(".w-text a.text-board-link").getAttribute("data-href");
if (href !== `/b/${next.id}`) throw new Error(`stored href: ${href}`);
await until("title on hover", async () => /次のボード/.test((await M.locator(".w-text a.text-board-link").getAttribute("title")) ?? ""));
await until("backlink", async () => (await owner.api("GET", `/api/boards/${next.id}/backlinks`)).boards.some((b) => b.id === board.id), 8000);
await M.getByRole("button", { name: "編集モード" }).click();
await M.locator(".w-text a.text-board-link").click();
await M.waitForURL(new RegExp(`/(b/${next.id}|s/next-${run})`));
await M.goto(`${URL}/b/${board.id}`);
await M.waitForSelector(".status-synced");
ok(`本文のボード間リンク: ${href} として残り、閲覧モードで押すと次のボードが開き、被リンクに入る`);

// ---- 6. the static site of linked boards ----
await O.mouse.click(700, 820);
await O.getByRole("button", { name: "管理" }).click();
await O.getByRole("tab", { name: "複製・書き出し" }).click();
await O.getByRole("button", { name: /まとめて静的サイトにする/ }).click();
await O.locator(".site-boards li", { hasText: "次のボード" }).waitFor();
if (!(await O.getByRole("checkbox", { name: "次のボード" }).isChecked())) throw new Error("linked board not chosen");
await shot(O, "6-site");
const [download] = await Promise.all([O.waitForEvent("download"), O.getByRole("button", { name: /個のボードを書き出す/ }).click()]);
const zip = readFileSync(await download.path());
const names = zip.toString("latin1");
if (zip.subarray(0, 2).toString() !== "PK" || !names.includes("index.html") || !names.includes(`next-${run}/index.html`) || !names.includes(`start-${run}/index.html`))
  throw new Error("site zip is missing pages");
await O.getByRole("button", { name: "閉じる" }).click();
await shot(O, "6-board");
ok(`複数ボードの静的サイト: 入口と次のボードが 1 つの zip に入る (${(zip.length / 1024).toFixed(0)} KB)`);

// ---- 7. checklist: drag an item to the top ----
await O.keyboard.press("k");
await O.mouse.click(900, 300);
await O.getByRole("button", { name: "項目を追加" }).click();
for (const [i, t] of ["一つ目", "二つ目", "三つ目"].entries()) {
  if (i) await O.keyboard.press("Enter");
  await O.keyboard.type(t);
}
await O.keyboard.press("Escape");
const grips = O.locator(".todo-grip");
const from = await grips.nth(2).boundingBox();
const to = await O.locator(".todo-item").nth(0).boundingBox();
await O.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
await O.mouse.down();
await O.mouse.move(to.x + 40, to.y + 8, { steps: 8 });
await O.mouse.up();
const order = async (p) => (await p.locator(".todo-text").evaluateAll((els) => els.map((e) => e.value ?? e.textContent))).join(",");
await until("new order on the other screen", async () => (await order(M)) === "三つ目,一つ目,二つ目");
await shot(M, "7-todo-drag");
ok("チェックリスト: つまみをドラッグして並べ替え、もう 1 人にも届く");

// ---- 8. timer: "終了" at zero, and start begins again from the full time ----
await O.mouse.click(700, 820);
await O.keyboard.press("w");
await O.mouse.click(1150, 600);
await O.getByRole("button", { name: "1分", exact: true }).click();
await O.mouse.click(700, 820);
const T = await owner.ctx.newPage();
owner.watch(T);
await T.clock.install();
await T.goto(`${URL}/b/${board.id}`);
await T.waitForSelector(".status-synced");
await T.getByRole("button", { name: "開始" }).click();
// past 5 minutes, so the page measures the server's clock again before the restart
// (the server refuses a timer started far from its own clock, D65)
await T.clock.runFor(301_000);
await T.locator(".timer-done", { hasText: "終了" }).waitFor();
await shot(T, "8-timer-done");
await T.getByRole("button", { name: "もう一度" }).click();
await T.clock.runFor(1_000);
await until("restarted", async () => {
  const t = ((await T.locator(".timer-digits").textContent()) ?? "").trim();
  return /^0?1:00$|^0?0:59$/.test(t);
});
if (await T.locator(".timer-done").count()) throw new Error("still finished after restart");
await T.close();
ok("タイマー: 0 で「終了」と出て、「もう一度」で最初の時間から数え直す");

await browser.close();
if (errors.length) {
  console.error("console errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("M10 OK");
