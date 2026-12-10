import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import * as Y from "yjs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createWidgetMap, docFromState, getWidgetsMap, widgetToJSON, type WidgetData } from "@hiroba/shared";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const other = new Client(null as never);
let ownerId = "";
let boardId = "";
let imageSrc = "";
const w = (over: Partial<WidgetData>): Omit<WidgetData, "id"> => ({
  type: "sticky", x: 10, y: 10, w: 100, h: 100, rotation: 0, z: "a0", locked: false, style: {}, props: {},
  text: "", v: 1, createdBy: ownerId, createdAt: 1, updatedBy: ownerId, updatedAt: 1, ...over,
});
const form = (buf: Uint8Array, name = "board.hiroba.zip", type = "application/zip") => {
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(buf)], { type }), name);
  return f;
};
async function download(c: Client, id: string) {
  const r = await fetch(`${t.http}/api/boards/${id}/export`, { headers: { cookie: c.cookie } });
  return { status: r.status, headers: r.headers, zip: new Uint8Array(await r.arrayBuffer()) };
}

beforeAll(async () => {
  t = await startServer();
  Object.assign(owner, { t });
  Object.assign(other, { t });
  ownerId = (await owner.signup("owner")).id;
  await other.signup("other");
  boardId = (await owner.req("POST", "/api/boards", { title: "書き出しテスト" })).json.board.id;

  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#ff8800" } }).png().toBuffer();
  const f = new FormData();
  f.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
  imageSrc = (await owner.req("POST", `/api/assets?board=${boardId}`, f)).json.asset.src;

  const a = owner.connect(boardId);
  await a.synced;
  const ws = getWidgetsMap(a.doc);
  ws.set("s1", createWidgetMap(w({ text: "付箋です" })));
  ws.set("img", createWidgetMap(w({ type: "image", text: undefined, props: { src: imageSrc, alt: "オレンジ" } })));
  ws.set("chat1", createWidgetMap(w({ type: "chat", text: undefined, w: 340, h: 420, props: { title: "雑談" } })));
  ws.set("cal1", createWidgetMap(w({ type: "calendar", text: undefined, w: 580, h: 480, props: { title: "予定", view: "month" } })));
  await until(() => a.providerInner.unsyncedChanges === 0);
  a.provider.destroy();
  await owner.req("POST", `/api/boards/${boardId}/chat/chat1`, { body: "こんにちは" });
  await owner.req("POST", `/api/boards/${boardId}/calendars/cal1/events`, { title: "集まり", startsAt: "2026-12-24T10:00:00Z", endsAt: "2026-12-24T12:00:00Z", allDay: false, note: "" });
});
afterAll(() => t.stop());

describe("export", () => {
  it("is for the owner only", async () => {
    expect((await download(other, boardId)).status).toBe(404); // not a member: the board is invisible
    expect((await download(new Client(t), boardId)).status).toBe(401);
  });

  it("packs the document, chat, calendar and images", async () => {
    const r = await download(owner, boardId);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/zip");
    expect(r.headers.get("content-disposition")).toContain(encodeURIComponent("書き出しテスト"));
    const files = unzipSync(r.zip);
    const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
    expect(manifest).toMatchObject({ format: "hiroba-board", version: 1, title: "書き出しテスト" });
    const doc = docFromState(files["board.yjs"]!);
    expect(getWidgetsMap(doc).size).toBe(4);
    expect(JSON.parse(strFromU8(files["chat.json"]!))).toMatchObject([{ room: "chat1", author: "owner", body: "こんにちは" }]);
    expect(JSON.parse(strFromU8(files["calendar.json"]!))).toMatchObject([{ calendar: "cal1", title: "集まり", allDay: false }]);
    const images = Object.keys(files).filter((n) => n.startsWith("images/"));
    expect(images).toEqual([`images/${imageSrc.split("/").pop()}.png`]);
  });
});

describe("import", () => {
  it("round-trips into a new private board owned by the importer", async () => {
    const zip = (await download(owner, boardId)).zip;
    const r = await other.req("POST", "/api/boards/import", form(zip));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ widgets: 4, skipped: 0, images: 1, chat: 1, events: 1 });
    const id = r.json.board.id;
    expect(id).not.toBe(boardId);
    const b = await other.req("GET", `/api/boards/${id}`);
    expect(b.json.board).toMatchObject({ title: "書き出しテスト", role: "owner", visibility: "private" });

    const c = other.connect(id);
    await c.synced;
    const widgets = getWidgetsMap(c.doc);
    expect(widgets.get("s1")?.get("text")?.toString()).toBe("付箋です");
    const img = widgetToJSON("img", widgets.get("img")!);
    expect(img.props.src).toMatch(/^\/assets\/[0-9a-f]{64}$/);
    expect((await fetch(`${t.http}${img.props.src}/256`)).status).toBe(200);
    c.provider.destroy();

    const chat = await other.req("GET", `/api/boards/${id}/chat/chat1`);
    expect(chat.json.messages).toMatchObject([{ author: "owner", body: "こんにちは", userId: null }]);
    const ev = await other.req("GET", `/api/boards/${id}/calendars/cal1/events?from=2026-12-01T00:00:00Z&to=2027-01-01T00:00:00Z`);
    expect(ev.json.events).toMatchObject([{ title: "集まり" }]);
  });

  it("skips widgets that would not be accepted on the board", async () => {
    const doc = new Y.Doc();
    const ws = getWidgetsMap(doc);
    ws.set("ok", createWidgetMap(w({ text: "ok" })));
    ws.set("bad", createWidgetMap(w({ type: "button", text: undefined, props: { label: "x", action: { kind: "openUrl", url: "javascript:alert(1)" } } })));
    ws.set("huge", createWidgetMap(w({ x: 1e12 })));
    const zip = zipSync({
      "manifest.json": strToU8(JSON.stringify({ format: "hiroba-board", version: 1, title: "手作り", guestPolicy: { canEdit: true, evil: "x", editableFrameIds: ["nope"] } })),
      "board.yjs": Y.encodeStateAsUpdate(doc),
      "chat.json": strToU8(JSON.stringify([{ room: "bad", author: "x", body: "orphan", at: "2026-01-01T00:00:00Z" }])),
      "evil.sh": strToU8("rm -rf /"),
    });
    const r = await other.req("POST", "/api/boards/import", form(zip));
    expect(r.json).toMatchObject({ widgets: 1, skipped: 2, chat: 0 });
    const b = await other.req("GET", `/api/boards/${r.json.board.id}`);
    expect(b.json.board.guestPolicy).toMatchObject({ canEdit: true, editableFrameIds: [] });
    expect(b.json.board.guestPolicy.evil).toBeUndefined();
  });

  it("refuses things that are not board archives", async () => {
    expect((await other.req("POST", "/api/boards/import", form(strToU8("not a zip")))).status).toBe(400);
    expect((await other.req("POST", "/api/boards/import", form(zipSync({ "readme.txt": strToU8("hi") })))).status).toBe(400);
    const wrong = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "other", version: 1, title: "x" })), "board.yjs": new Uint8Array([0, 0]) });
    expect((await other.req("POST", "/api/boards/import", form(wrong))).status).toBe(400);
    const newer = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "hiroba-board", version: 99, title: "x" })), "board.yjs": new Uint8Array([0, 0]) });
    expect((await other.req("POST", "/api/boards/import", form(newer))).status).toBe(400);
    const broken = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "hiroba-board", version: 1, title: "x" })), "board.yjs": strToU8("garbage") });
    expect((await other.req("POST", "/api/boards/import", form(broken))).status).toBe(400);
    expect((await new Client(t).req("POST", "/api/boards/import", form(zipSync({})))).status).toBe(401);
  });

  it("refuses an entry whose unpacked size is over the limit (zip bomb)", async () => {
    const bomb = zipSync({
      "manifest.json": strToU8(JSON.stringify({ format: "hiroba-board", version: 1, title: "bomb" })),
      "board.yjs": [new Uint8Array(70 * 1024 * 1024), { level: 9 }],
    });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const r = await other.req("POST", "/api/boards/import", form(bomb));
    expect(r.status).toBe(400);
  });
});
