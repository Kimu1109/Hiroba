/**
 * End-to-end check of M5 features (plugins) in real browsers.
 *
 *   node e2e/m5.mjs [--url http://localhost:3000] [--shots dir]
 *
 * Needs a fresh database (the first account becomes the admin who installs the plugin).
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { zipSync } = require("fflate");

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

// ---- the admin installs the example plugin from a zip ----
const admin = await context("admin");
await admin.api("POST", "/api/auth/signup", { email: `admin-${run}@example.com`, password: "correct horse battery", displayName: "Admin" });
const dir = mkdtempSync(`${tmpdir()}/hiroba-plugin-`);
const ex = new globalThis.URL("../plugins/examples/vote/", import.meta.url);
writeFileSync(`${dir}/vote.zip`, zipSync({ "manifest.json": readFileSync(new globalThis.URL("manifest.json", ex)), "index.html": readFileSync(new globalThis.URL("index.html", ex)) }));
const A = admin.page;
await A.goto(`${URL}/admin`);
await A.getByRole("tab", { name: "プラグイン" }).click();
await A.getByLabel("プラグインを追加").setInputFiles(`${dir}/vote.zip`);
await A.locator(".admin-plugins li", { hasText: "投票" }).waitFor();
ok("the admin installed a plugin from a zip");

// ---- someone adds it to a board and uses it; a viewer sees the result live ----
await admin.api("PUT", "/api/admin/settings", { allowSignup: true });
const { board } = await admin.api("POST", "/api/boards", { title: "ランチ投票" });
const viewer = await context("viewer");
await viewer.api("POST", "/api/auth/signup", { email: `viewer-${run}@example.com`, password: "correct horse battery", displayName: "Viewer" });
const inv = await admin.api("POST", `/api/boards/${board.id}/invites`, { role: "viewer" });
await viewer.api("POST", `/api/invites/${inv.invite.url.split("/invite/")[1]}/accept`);

await A.goto(`${URL}/b/${board.id}`);
await A.waitForSelector(".status-synced");
await A.getByRole("button", { name: "プラグイン", exact: true }).click();
await A.getByRole("menuitem", { name: /投票/ }).click();
const plugin = A.frameLocator(".w-plugin iframe");
await plugin.getByLabel("選択肢を追加").fill("カレー");
await plugin.getByLabel("選択肢を追加").press("Enter");
await plugin.getByLabel("選択肢を追加").fill("そば");
await plugin.getByLabel("選択肢を追加").press("Enter");
await plugin.getByRole("button", { name: /^カレー\s*\d/ }).click();
await plugin.getByRole("button", { name: /^カレー\s*\d/ }).click();
await plugin.getByRole("button", { name: /^そば\s*\d/ }).click();
ok("a plugin widget runs on the board and keeps its data");

const V = viewer.page;
await V.goto(`${URL}/b/${board.id}`);
const vplugin = V.frameLocator(".w-plugin iframe");
await vplugin.getByRole("button", { name: /^カレー\s*2$/ }).waitFor();
await plugin.getByRole("button", { name: /^そば\s*\d/ }).click();
await vplugin.getByRole("button", { name: /^そば\s*2$/ }).waitFor();
await vplugin.getByText("このボードでは投票できません").waitFor();
await shot(V, "m5-1-plugin");
ok("another member sees the plugin's data change live (read-only for a viewer)");

// the plugin cannot reach the network or this site
const blocked = await A.evaluate(async () => {
  const f = document.querySelector(".w-plugin iframe");
  return { sandbox: f.getAttribute("sandbox"), cookieVisible: (() => { try { return !!f.contentDocument; } catch { return false; } })() };
});
if (blocked.sandbox !== "allow-scripts" || blocked.cookieVisible) throw new Error(`plugin not isolated: ${JSON.stringify(blocked)}`);
ok("the plugin runs isolated (sandboxed, no access to the board page)");

if (errors.length) {
  console.error("page errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else console.log("all good");
await browser.close();
