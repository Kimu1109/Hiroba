import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWidgetMap, getWidgetsMap, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const editor = new Client(null as never);
const visitorUser = new Client(null as never);
let ownerId = "";
let boardId = "";
const slug = `draft-${Date.now()}`;
const sticky = (by: string, text: string, x = 0): Omit<WidgetData, "id"> => ({
  type: "sticky", x, y: 0, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {}, text, v: 1, createdBy: by, createdAt: 1, updatedBy: by, updatedAt: 1,
});
const published = async (c: Client) => {
  const r = await fetch(`${t.http}/api/boards/${boardId}/published`, { headers: c.cookie ? { cookie: c.cookie } : {} });
  if (r.status !== 200) return { status: r.status, texts: [] as string[] };
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(await r.arrayBuffer()));
  const texts: string[] = [];
  getWidgetsMap(doc).forEach((m) => texts.push(String(m.get("text") ?? "")));
  return { status: 200, texts: texts.sort() };
};
const page = async () => (await fetch(`${t.http}/s/${slug}`)).text();

beforeAll(async () => {
  const dist = await mkdtemp(join(tmpdir(), "hiroba-dist-"));
  await writeFile(join(dist, "index.html"), '<!doctype html><html><head><title>Hiroba</title></head><body><div id="root"></div></body></html>');
  t = await startServer({ webDist: dist });
  for (const [c, n] of [[owner, "owner"], [editor, "editor"], [visitorUser, "visitor"]] as const) {
    Object.assign(c, { t });
    const u = await c.signup(n);
    if (c === owner) ownerId = u.id;
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "お知らせ" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "editor" });
  await editor.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view", slug });
  const c = owner.connect(boardId);
  await c.synced;
  getWidgetsMap(c.doc).set("a", createWidgetMap(sticky(ownerId, "第1版")));
  await until(() => c.providerInner.unsyncedChanges === 0);
  c.provider.destroy();
});
afterAll(() => t.stop());

describe("draft mode (D11)", () => {
  it("is live by default: visitors connect to the live board", async () => {
    expect((await new Client(t).req("GET", `/api/public/${slug}`)).json.board).toMatchObject({ publishMode: "live", publishedView: false });
    const v = new Client(t).connect(boardId);
    await v.synced;
    expect(getWidgetsMap(v.doc).size).toBe(1);
    v.provider.destroy();
  });

  it("switching to draft publishes the current state and moves visitors to it", async () => {
    expect((await editor.req("PUT", `/api/boards/${boardId}/publish-mode`, { mode: "draft" })).status).toBe(403);
    const r = await owner.req("PUT", `/api/boards/${boardId}/publish-mode`, { mode: "draft" });
    expect(r.json.board).toMatchObject({ publishMode: "draft", publishedView: false });
    expect(r.json.board.publishedAt).toBeTruthy();
    // visitors (anonymous, or logged in but not members) are told to read the published copy
    expect((await new Client(t).req("GET", `/api/public/${slug}`)).json.board.publishedView).toBe(true);
    expect((await visitorUser.req("GET", `/api/public/${slug}`)).json.board.publishedView).toBe(true);
    expect((await editor.req("GET", `/api/boards/${boardId}`)).json.board.publishedView).toBe(false);
    expect(await published(new Client(t))).toEqual({ status: 200, texts: ["第1版"] });
  });

  it("keeps visitors off the live board while members edit it", async () => {
    const v = new Client(t).connect(boardId);
    await until(() => !!v.authFailed());
    v.provider.destroy();
    const e = editor.connect(boardId);
    await e.synced;
    const editorId = (await editor.req("GET", "/api/me")).json.user.id;
    getWidgetsMap(e.doc).set("b", createWidgetMap(sticky(editorId, "下書き中", 200)));
    await until(() => e.providerInner.unsyncedChanges === 0);
    expect(e.rejections).toEqual([]);
    expect((await published(new Client(t))).texts).toEqual(["第1版"]);
    expect(await page()).not.toContain("下書き中"); // the server-rendered page shows the published version too

    // publishing makes the draft visible
    expect((await visitorUser.req("POST", `/api/boards/${boardId}/publish`)).status).toBe(403);
    const x = owner.connect(boardId);
    await x.synced;
    expect((await editor.req("POST", `/api/boards/${boardId}/publish`)).status).toBe(200);
    await until(() => x.events.some((ev) => ev.type === "published"));
    x.provider.destroy();
    e.provider.destroy();
    expect((await published(new Client(t))).texts).toEqual(["下書き中", "第1版"]);
    expect(await page()).toContain("下書き中");
  });

  it("cannot be combined with guest editing", async () => {
    expect((await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-edit" })).status).toBe(400);
  });

  it("back to live: visitors may connect again", async () => {
    await owner.req("PUT", `/api/boards/${boardId}/publish-mode`, { mode: "live" });
    const v = new Client(t).connect(boardId);
    await v.synced;
    expect(getWidgetsMap(v.doc).size).toBe(2);
    v.provider.destroy();
    expect((await editor.req("POST", `/api/boards/${boardId}/publish`)).status).toBe(400);
  });
});
