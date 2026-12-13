import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { strFromU8, unzipSync } from "fflate";
import { createWidgetMap, getMetaMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";
import { hourIn } from "../src/mailer.ts";

interface Sent {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
}
const sent: Sent[] = [];
let failing = false;
const transport = {
  name: "capture",
  version: "1",
  send(mail: { data: Sent }, cb: (err: Error | null, info?: unknown) => void) {
    if (failing) return cb(new Error("421 try later"));
    sent.push(mail.data);
    cb(null, { messageId: String(sent.length) });
  },
};

let t: TestServer;
const owner = new Client(null as never);
const bob = new Client(null as never); // editor
const carol = new Client(null as never); // viewer
let ownerId = "";
let bobId = "";
let carolId = "";
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];
const w = (by: string, over: Partial<WidgetData> = {}): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 10, y: 10, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1, ...over,
});
const invite = async (board: string, c: Client, role: "editor" | "viewer") => {
  const inv = await owner.req("POST", `/api/boards/${board}/invites`, { role });
  await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
};
const notify = (userId: string, kind = "mention", board = boardId, excerpt = "見てください") =>
  t.server.db.query(
    "INSERT INTO notifications (id, user_id, kind, board_id, thread_id, comment_id, actor_name, excerpt) VALUES ($1, $2, $3, $4, 'th1', 'c1', 'owner', $5)",
    [`n${Math.random().toString(36).slice(2)}`, userId, kind, board, excerpt],
  );
const verify = async (c: Client) => {
  sent.length = 0;
  expect((await c.req("POST", "/api/me/email/verify")).status).toBe(200);
  const tok = /\/verify-email\/([^\s"<]+)/.exec(sent.at(-1)!.text)![1]!;
  return (await c.req("POST", `/api/email/verify/${tok}`)).status;
};
/** A text widget whose rich text links somewhere. */
const linkText = (doc: Y.Doc, id: string, href: string, by: string) => {
  const m = createWidgetMap(w(by, { type: "text", rich: "" }));
  getWidgetsMap(doc).set(id, m);
  const p = (m.get("rich") as Y.XmlFragment).get(0) as Y.XmlElement;
  const x = new Y.XmlText();
  p.insert(0, [x]);
  x.insert(0, "リンク", { link: { href } });
};

beforeAll(async () => {
  t = await startServer({ mailTransport: transport, mailDelays: { first: 0, perBoard: 60_000 } });
  for (const c of [owner, bob, carol]) Object.assign(c, { t });
  ownerId = (await owner.signup("owner")).id;
  bobId = (await bob.signup("bob")).id;
  carolId = (await carol.signup("carol")).id;
  boardId = (await owner.req("POST", "/api/boards", { title: "企画" })).json.board.id;
  await invite(boardId, bob, "editor");
  await invite(boardId, carol, "viewer");
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("settings and confirming the address (D68, D72)", () => {
  it("reads and changes the settings", async () => {
    const s = (await bob.req("GET", "/api/me/settings")).json;
    expect(s).toMatchObject({ email: "bob@example.com", emailVerified: false, notifyEmail: "instant", notifyExcerpt: true, digestHour: 8, theme: "system", mailEnabled: true });
    expect((await bob.req("PUT", "/api/me/settings", { theme: "dark", tz: "Asia/Tokyo" })).status).toBe(200);
    expect((await bob.req("PUT", "/api/me/settings", { tz: "Mars/Olympus" })).status).toBe(400);
    expect((await bob.req("GET", "/api/me")).json.user.theme).toBe("dark");
    expect((await bob.req("GET", "/api/me")).json.config.mail).toBe(true);
  });

  it("confirms the address from the mailed link only", async () => {
    expect((await owner.req("POST", "/api/email/verify/bad.token")).status).toBe(400);
    expect(await verify(bob)).toBe(200);
    expect((await bob.req("GET", "/api/me/settings")).json.emailVerified).toBe(true);
    expect(await verify(carol)).toBe(200);
    // a link for another address does nothing
    const tok = t.server.mailer.verifyToken(ownerId, "someone@else.example");
    expect((await owner.req("POST", `/api/email/verify/${tok}`)).status).toBe(400);
  });
});

describe("notification mail (D68)", () => {
  it("mails confirmed people, one mail per board at a time", async () => {
    sent.length = 0;
    await notify(bobId);
    await notify(ownerId); // not confirmed: no mail
    await t.server.mailer.compose();
    await t.server.mailer.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("bob@example.com");
    expect(sent[0]!.subject).toContain("owner さんがあなたをメンションしました");
    expect(sent[0]!.text).toContain("「見てください」");
    expect(sent[0]!.text).toContain(`/b/${boardId}#c=th1`);
    expect(sent[0]!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    // within 10 minutes of the last mail about this board: waits
    await notify(bobId, "reply");
    await t.server.mailer.compose();
    await t.server.mailer.flush();
    expect(sent).toHaveLength(1);
    await t.server.db.query("UPDATE email_outbox SET created_at = now() - interval '11 minutes'");
    await notify(bobId, "assigned");
    await t.server.mailer.compose();
    await t.server.mailer.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toContain("新しい通知が 2 件");
    expect(sent[1]!.text).toContain("コメントに返信しました");
    expect(sent[1]!.text).toContain("#w=th1");
  });

  it("does not mail what was read in the app, or without the excerpt when asked", async () => {
    sent.length = 0;
    await t.server.db.query("UPDATE email_outbox SET created_at = now() - interval '11 minutes'");
    await notify(bobId);
    await t.server.db.query("UPDATE notifications SET read_at = now() WHERE user_id = $1", [bobId]);
    await t.server.mailer.compose();
    expect(await t.server.db.query("SELECT 1 FROM email_outbox WHERE sent_at IS NULL")).toHaveLength(0);
    await bob.req("PUT", "/api/me/settings", { notifyExcerpt: false });
    await notify(bobId, "mention", boardId, "ひみつの話");
    await t.server.mailer.compose();
    await t.server.mailer.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).not.toContain("ひみつの話");
    await bob.req("PUT", "/api/me/settings", { notifyExcerpt: true });
  });

  it("stops mail from the link: one board, or all of it, also by one click", async () => {
    const link = /\/unsubscribe\/([^\s"<]+)/.exec(sent[0]!.text)![1]!;
    const anon = new Client(t);
    const info = await anon.req("GET", `/api/email/unsubscribe/${link}`);
    expect(info.json).toMatchObject({ email: "b***@example.com", board: { title: "企画", muted: false }, allOff: false });
    // a mail client's one-click post: a form, no X-Hiroba header
    const res = await fetch(`${t.http}/api/email/unsubscribe/${link}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    expect(res.status).toBe(200);
    expect((await anon.req("GET", `/api/email/unsubscribe/${link}`)).json.board.muted).toBe(true);
    sent.length = 0;
    await t.server.db.query("UPDATE email_outbox SET created_at = now() - interval '11 minutes'");
    await notify(bobId);
    await t.server.mailer.compose();
    await t.server.mailer.flush();
    expect(sent).toHaveLength(0);
    expect((await bob.req("GET", "/api/me/settings")).json.mutedBoards).toEqual([{ id: boardId, title: "企画" }]);
    await bob.req("PUT", "/api/me/settings", { unmute: [boardId] });
    // everything off
    expect((await anon.req("POST", `/api/email/unsubscribe/${link}`, { scope: "all" })).json.scope).toBe("all");
    expect((await bob.req("GET", "/api/me/settings")).json.notifyEmail).toBe("off");
    expect((await anon.req("GET", "/api/email/unsubscribe/x.y")).status).toBe(400);
    await bob.req("PUT", "/api/me/settings", { notifyEmail: "instant" });
  });

  it("sends a daily digest at the person's hour", async () => {
    expect(hourIn("Asia/Tokyo", new Date("2026-12-13T00:30:00Z"))).toBe(9);
    expect(hourIn("Nowhere/Land", new Date("2026-12-13T00:30:00Z"))).toBe(0);
    await carol.req("PUT", "/api/me/settings", { notifyEmail: "digest", digestHour: 9, tz: "Asia/Tokyo" });
    await t.server.db.query("UPDATE notifications SET emailed_at = now()"); // what the tests above left
    sent.length = 0;
    await notify(carolId);
    await notify(carolId, "reply");
    await t.server.mailer.compose(new Date("2026-12-13T05:00:00Z")); // 14:00 in Tokyo: not yet
    await t.server.mailer.flush();
    expect(sent).toHaveLength(0);
    await t.server.mailer.compose(new Date("2026-12-14T00:10:00Z")); // 9:10 in Tokyo
    await t.server.mailer.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain("きょうの通知 2 件");
    // once a day
    await notify(carolId);
    await t.server.mailer.compose(new Date("2026-12-14T00:40:00Z"));
    await t.server.mailer.flush();
    expect(sent).toHaveLength(1);
  });

  it("keeps a mail and tries again when the SMTP server fails", async () => {
    failing = true;
    await t.server.mailer.sendTest(ownerId, "owner@example.com");
    const row = await t.server.db.one<{ attempts: number; last_error: string; failed_at: Date | null; send_after: Date }>("SELECT attempts, last_error, failed_at, send_after FROM email_outbox WHERE kind = 'test'");
    expect(row).toMatchObject({ attempts: 1, failed_at: null });
    expect(row!.last_error).toContain("421");
    expect(new Date(row!.send_after).getTime()).toBeGreaterThan(Date.now() + 30_000);
    const st = (await owner.req("GET", "/api/admin/email")).json;
    expect(st).toMatchObject({ enabled: true, waiting: 1 });
    expect(st.retrying[0].error).toContain("421");
    failing = false;
    await t.server.db.query("UPDATE email_outbox SET send_after = now() WHERE kind = 'test'");
    await t.server.mailer.flush();
    expect(sent.at(-1)!.subject).toContain("テストメール");
    expect((await bob.req("GET", "/api/admin/email")).status).toBe(403);
  });
});

describe("forgot password by mail (D68)", () => {
  it("mails a reset link to confirmed addresses, and says the same either way", async () => {
    sent.length = 0;
    const anon = new Client(t);
    expect((await anon.req("POST", "/api/auth/forgot", { email: "nobody@example.com" })).json).toEqual({ ok: true });
    expect((await anon.req("POST", "/api/auth/forgot", { email: "owner@example.com" })).json).toEqual({ ok: true }); // not confirmed
    expect(sent).toHaveLength(0);
    expect((await anon.req("POST", "/api/auth/forgot", { email: "BOB@example.com" })).json).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    const tok = /\/reset\/([^\s"<]+)/.exec(sent[0]!.text)![1]!;
    expect((await anon.req("GET", `/api/auth/reset/${tok}`)).json.email).toBe("bob@example.com");
  });

  it("is refused without SMTP", async () => {
    const t2 = await startServer();
    const r = await new Client(t2).req("POST", "/api/auth/forgot", { email: "a@b.c" });
    expect(r.status).toBe(409);
    expect((await new Client(t2).req("GET", "/api/me")).json.config.mail).toBe(false);
    await t2.stop();
  });
});

describe("board background (D71)", () => {
  it("editors set it, checked by the server", async () => {
    const c = bob.connect(boardId);
    open.push(c);
    await c.synced;
    getMetaMap(c.doc).set("background", { color: "#bbf7d0", pattern: "lines", gridSize: 32 });
    await until(() => !!t.server.sync.hocuspocus.documents.get(boardId)?.getMap("meta").get("background"));
    getMetaMap(c.doc).set("background", { color: "red", pattern: "lines", gridSize: 32 });
    await until(() => c.rejections.length > 0);
    expect(await t.server.sync.readMeta(boardId, "background")).toEqual({ color: "#bbf7d0", pattern: "lines", gridSize: 32 });
  });
});

describe("text links and a site of several boards (D69, D70)", () => {
  let about = "";
  let secret = "";
  let faq = "";
  beforeAll(async () => {
    about = (await owner.req("POST", "/api/boards", { title: "About" })).json.board.id;
    secret = (await owner.req("POST", "/api/boards", { title: "非公開" })).json.board.id;
    faq = (await owner.req("POST", "/api/boards", { title: "FAQ" })).json.board.id;
    await owner.req("PATCH", `/api/boards/${about}`, { visibility: "public-view", slug: "about" });
    await owner.req("PATCH", `/api/boards/${faq}`, { visibility: "public-view", slug: "faq" });
    const home = owner.connect(boardId);
    open.push(home);
    await home.synced;
    linkText(home.doc, "L1", `/b/${about}#w=F1`, ownerId);
    linkText(home.doc, "L2", `/b/${secret}`, ownerId);
    const a = owner.connect(about);
    open.push(a);
    await a.synced;
    getWidgetsMap(a.doc).set("F1", createWidgetMap(w(ownerId, { type: "frame", w: 600, h: 400, props: { title: "はじめに", showInToc: true } })));
    linkText(a.doc, "L3", `/b/${faq}`, ownerId);
    linkText(a.doc, "L4", `/b/${boardId}`, ownerId);
    await new Promise((r) => setTimeout(r, 400));
    await t.server.sync.storeAll();
  });

  it("counts text links as links between boards", async () => {
    const back = (await owner.req("GET", `/api/boards/${about}/backlinks`)).json.boards.map((b: { id: string }) => b.id);
    expect(back).toContain(boardId);
  });

  it("lists the boards a site may hold, nearest first", async () => {
    const r = await owner.req("GET", `/api/boards/${boardId}/site-boards`);
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.json.boards.map((b: { id: string }) => [b.id, b]));
    expect(byId[boardId]).toMatchObject({ depth: 0, ok: true });
    expect(byId[about]).toMatchObject({ depth: 1, ok: true, slug: "about" });
    expect(byId[secret]).toMatchObject({ depth: 1, ok: false, reason: "not_public" });
    expect(byId[faq]).toMatchObject({ depth: 2, ok: true });
    expect((await carol.req("GET", `/api/boards/${boardId}/site-boards`)).status).toBe(403);
  });

  it("exports them as one site, linked to each other", async () => {
    const res = await fetch(`${t.http}/api/boards/${boardId}/static-site`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hiroba": "1", cookie: owner.cookie },
      body: JSON.stringify({ boards: [about, secret, faq], layout: "canvas", name: "私たちのサイト" }),
    });
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(files).sort();
    expect(names).toEqual([`${boardId}/index.html`, "about/index.html", "faq/index.html", "index.html"].sort());
    const index = strFromU8(files["index.html"]!);
    expect(index).toContain("私たちのサイト");
    expect(index.indexOf(`${boardId}/index.html`)).toBeLessThan(index.indexOf("about/index.html"));
    const home = strFromU8(files[`${boardId}/index.html`]!);
    expect(home).toContain('href="../about/index.html#w=F1"');
    expect(home).not.toContain(secret); // a private board is not linked (nor named)
    expect(home).toContain('<a class="home" href="../index.html">← 私たちのサイト</a>');
    const aboutPage = strFromU8(files["about/index.html"]!);
    expect(aboutPage).toContain('href="../faq/index.html"');
    expect(aboutPage).toContain(`href="../${boardId}/index.html"`);
  });

  it("links the public page from a single board's export", async () => {
    const res = await fetch(`${t.http}/api/boards/${boardId}/static?layout=canvas`, { headers: { cookie: owner.cookie } });
    const html = strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))["index.html"]!);
    expect(html).toContain('href="http://localhost:3000/s/about#w=F1"');
  });
});
