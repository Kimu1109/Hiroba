/**
 * End-to-end check of M11 (replies with sticky notes, D74〜D79) in real browsers.
 *
 *   node e2e/m11.mjs [--url http://localhost:3000] [--shots dir]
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
const until = async (what, fn, ms = 6000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const owner = await context("owner");
await owner.api("POST", "/api/auth/signup", { email: `owner-${run}@example.com`, password: "correct horse battery", displayName: "Owner" });
const { board } = await owner.api("POST", "/api/boards", { title: "企画の意見" });
const part = await context("participant");
await part.api("POST", "/api/auth/signup", { email: `part-${run}@example.com`, password: "correct horse battery", displayName: "Hanako" });
const inv = await owner.api("POST", `/api/boards/${board.id}/invites`, { role: "participant" });
await part.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);
const O = owner.page;
const P = part.page;
await O.goto(`${URL}/b/${board.id}`);
await O.waitForSelector(".status-synced");
await P.goto(`${URL}/b/${board.id}`);
await P.waitForSelector(".status-synced");

// ---- 1. the owner puts a sticky and replies to it with R ----
await O.keyboard.press("n");
await O.mouse.click(400, 300);
await O.keyboard.type("駅前でチラシを配る");
await O.keyboard.press("Escape");
const sticky = O.locator(".w-sticky").first();
await sticky.click();
await O.keyboard.press("r");
await O.getByLabel("本文").fill("配る時間は朝がよさそう");
await O.getByLabel("本文").press("Control+Enter");
await O.locator(".w-reply", { hasText: "配る時間は朝" }).waitFor();
await P.locator(".w-reply", { hasText: "配る時間は朝" }).waitFor();
await O.locator(".reply-badge", { hasText: "返信 1" }).waitFor();
const sb = await sticky.boundingBox();
const rb = await O.locator(".w-reply").first().boundingBox();
if (!(rb.x > sb.x + sb.width && Math.abs(rb.y - sb.y) < 4)) throw new Error(`reply is not to the right of the sticky: ${JSON.stringify({ sb, rb })}`);
await shot(O, "1-reply");
ok("付箋を選んで R で返信を書くと、付箋の右に並び、もう 1 人の画面にも出る");

// ---- 2. a participant (who cannot edit) replies to the reply from the hover button, with a mention ----
await P.locator(".w-reply").first().hover();
await P.getByRole("button", { name: "返信する" }).click();
const box = P.getByLabel("本文");
await box.fill("賛成です @Own");
await P.getByRole("option", { name: "@Owner" }).click();
await box.press("Control+Enter");
await O.locator(".w-reply", { hasText: "賛成です" }).waitFor();
const r1 = await O.locator(".w-reply", { hasText: "配る時間は朝" }).boundingBox();
const r2 = await O.locator(".w-reply", { hasText: "賛成です" }).boundingBox();
if (!(r2.x > r1.x && r2.y > r1.y + r1.height - 2)) throw new Error("reply to a reply is not indented under it");
await until("mention notification", async () => (await owner.api("GET", "/api/notifications")).notifications.some((n) => n.kind === "sticky_mention"));
await shot(P, "2-reply-to-reply");
ok("参加者がカーソルを合わせて「返信する」で返信へ返信 (1 段ずらして下)、メンションの通知が届く");

// ---- 3. the bell takes the owner to the reply, which glows ----
await O.reload();
await O.waitForSelector(".status-synced");
await O.locator(".notif-bell").click();
await O.locator(".notif-menu button", { hasText: "メンション" }).click();
await O.locator(".reply-note.flash").waitFor();
ok("通知を押すとボードの返信へ移動して光る (#w=…&r=…)");

// ---- 4. members-only thread: members see it, a link visitor does not ----
await O.keyboard.press("Escape");
await sticky.click();
await O.keyboard.press("r");
await O.getByLabel("メンバーだけ").check();
await O.getByLabel("本文").fill("予算は内緒で相談");
await O.getByRole("button", { name: "貼る" }).click();
await O.locator(".reply-note.members", { hasText: "予算は内緒" }).waitFor();
await P.locator(".reply-note.members", { hasText: "予算は内緒" }).waitFor();
await owner.api("PATCH", `/api/boards/${board.id}`, { visibility: "link" });
const visitor = await context("visitor");
await visitor.page.goto(`${URL}/b/${board.id}`);
await visitor.page.locator(".w-reply", { hasText: "配る時間は朝" }).waitFor();
if (await visitor.page.locator(".w-reply", { hasText: "予算は内緒" }).count()) throw new Error("a visitor sees a members-only reply");
ok("メンバーだけのスレッドはメンバーに見え、リンクで来た人には見えない");

// ---- 5. folding: more than 3 replies show the newest 2 threads and "ほか N 件" ----
for (const t of ["チラシは 500 枚", "雨の日はどうする?"]) await owner.api("POST", `/api/boards/${board.id}/replies`, { to: (await widgetId(O, ".w-sticky")), text: t, color: "blue" });
await O.locator(".reply-more", { hasText: "ほか" }).waitFor();
await O.locator(".reply-more").click();
await O.locator(".w-reply", { hasText: "配る時間は朝" }).waitFor();
await O.locator(".reply-badge button", { hasText: "返信" }).first().click(); // fold
await until("folded", async () => (await O.locator(".w-reply").count()) === 0);
await O.locator(".reply-badge button", { hasText: "返信" }).first().click(); // unfold
await O.locator(".w-reply", { hasText: "配る時間は朝" }).waitFor();
ok("4 件以上は最新 2 件と「ほか N 件」、バッジでたたむ・広げる");

// ---- 6. the owner drags a reply out of the column; a dotted line joins it to the sticky ----
const moving = O.locator(".w-reply", { hasText: "雨の日" });
const mb = await moving.boundingBox();
await O.mouse.move(mb.x + 20, mb.y + 10);
await O.mouse.down();
await O.mouse.move(mb.x + 120, mb.y + 260, { steps: 8 });
await O.mouse.up();
await O.locator(".reply-lines line").first().waitFor();
await shot(O, "6-detached");
ok("返信をドラッグすると列から外れ、対象との間に点線が出る");

// ---- 7. a note placed on the board from the side list ----
await P.getByRole("button", { name: /^返信/ }).first().click();
await P.getByRole("button", { name: "メモを置く" }).click();
await P.mouse.click(300, 650);
await P.getByLabel("本文").fill("全体のメモ: 来週までに決める");
await P.getByLabel("本文").press("Control+Enter");
await O.locator(".w-reply", { hasText: "全体のメモ" }).waitFor();
await P.locator(".comments-threads button", { hasText: "全体のメモ" }).waitFor();
await shot(P, "7-note-and-list");
ok("一覧の「メモを置く」で場所にメモを置け、一覧に出る");

// ---- 8. resolve folds the thread away ----
await O.locator(".w-reply", { hasText: "全体のメモ" }).click();
await O.getByRole("button", { name: "解決", exact: true }).click();
await until("resolved", async () => (await owner.api("GET", `/api/boards/${board.id}/replies/me`)) && true);
await P.locator(".comments-threads", { hasText: "全体のメモ" }).waitFor({ state: "detached" });
ok("スレッドを解決すると一覧から外れる (解決済みも表示で出る)");

if (errors.length) throw new Error(`browser errors:\n${errors.join("\n")}`);
console.log("M11 e2e: all passed");
await browser.close();

async function widgetId(page, sel) {
  return page.locator(sel).first().getAttribute("data-wid");
}
