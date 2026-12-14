import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, until, type TestServer } from "./helpers.ts";
import { toIcs } from "../src/routes/calendar.ts";

let t: TestServer;
const owner = new Client(null as never);
const viewer = new Client(null as never);
const editor = new Client(null as never);
let boardId = "";
const open: { provider: { destroy(): void } }[] = [];

beforeAll(async () => {
  t = await startServer();
  for (const c of [owner, viewer, editor]) Object.assign(c, { t });
  await owner.signup("owner");
  await viewer.signup("viewer");
  await editor.signup("editor");
  boardId = (await owner.req("POST", "/api/boards", { title: "部会, 2026" })).json.board.id;
  for (const [c, role] of [[viewer, "participant"], [editor, "editor"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
});
afterAll(async () => {
  open.forEach((o) => o.provider.destroy());
  await t.stop();
});

describe("chat", () => {
  it("lets any member post (viewers too), pushes it live, and keeps rooms apart", async () => {
    const a = owner.connect(boardId);
    open.push(a);
    await a.synced;
    const r = await viewer.req("POST", `/api/boards/${boardId}/chat/room-1`, { body: "  こんにちは  " });
    expect(r.status).toBe(200);
    expect(r.json.message).toMatchObject({ author: "viewer", body: "こんにちは" });
    await until(() => a.events.some((e) => e.type === "chat" && e.roomId === "room-1"));
    await owner.req("POST", `/api/boards/${boardId}/chat/room-2`, { body: "別の部屋" });
    const room1 = await owner.req("GET", `/api/boards/${boardId}/chat/room-1`);
    expect(room1.json.messages.map((m: { body: string }) => m.body)).toEqual(["こんにちは"]);
  });

  it("pages back through history", async () => {
    for (let i = 0; i < 7; i++) await editor.req("POST", `/api/boards/${boardId}/chat/page`, { body: `m${i}` });
    const p1 = await editor.req("GET", `/api/boards/${boardId}/chat/page?limit=3`);
    expect(p1.json.messages.map((m: { body: string }) => m.body)).toEqual(["m4", "m5", "m6"]);
    expect(p1.json.hasMore).toBe(true);
    const p2 = await editor.req("GET", `/api/boards/${boardId}/chat/page?limit=5&before=${encodeURIComponent(p1.json.messages[0].createdAt)}`);
    expect(p2.json.messages.map((m: { body: string }) => m.body)).toEqual(["m0", "m1", "m2", "m3"]);
    expect(p2.json.hasMore).toBe(false);
  });

  it("deletes own messages; the owner deletes any; others cannot", async () => {
    const mine = (await viewer.req("POST", `/api/boards/${boardId}/chat/del`, { body: "mine" })).json.message.id;
    const theirs = (await editor.req("POST", `/api/boards/${boardId}/chat/del`, { body: "theirs" })).json.message.id;
    expect((await viewer.req("DELETE", `/api/boards/${boardId}/chat/del/${theirs}`)).status).toBe(404);
    expect((await viewer.req("DELETE", `/api/boards/${boardId}/chat/del/${mine}`)).status).toBe(200);
    expect((await owner.req("DELETE", `/api/boards/${boardId}/chat/del/${theirs}`)).status).toBe(200);
    expect((await owner.req("GET", `/api/boards/${boardId}/chat/del`)).json.messages).toHaveLength(0);
  });

  it("keeps outsiders and anonymous posters out; rejects bad input", async () => {
    const outsider = new Client(t);
    await outsider.signup("outsider");
    expect((await outsider.req("GET", `/api/boards/${boardId}/chat/room-1`)).status).toBe(404);
    expect((await outsider.req("POST", `/api/boards/${boardId}/chat/room-1`, { body: "hi" })).status).toBe(404);
    // a link-shared board can be read anonymously, but not posted to
    await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "link" });
    const anon = new Client(t);
    expect((await anon.req("GET", `/api/boards/${boardId}/chat/room-1`)).status).toBe(200);
    expect((await anon.req("POST", `/api/boards/${boardId}/chat/room-1`, { body: "hi" })).status).toBe(401);
    expect((await owner.req("POST", `/api/boards/${boardId}/chat/room-1`, { body: "   " })).status).toBe(400);
    expect((await owner.req("POST", `/api/boards/${boardId}/chat/room-1`, { body: "x".repeat(2001) })).status).toBe(400);
    expect((await owner.req("GET", `/api/boards/${boardId}/chat/${encodeURIComponent("../x")}`)).status).toBe(400);
  });
});

describe("calendar", () => {
  const base = () => `/api/boards/${boardId}/calendars/cal-1/events`;
  const range = "?from=2026-12-01T00:00:00Z&to=2027-01-01T00:00:00Z";

  it("lets editors add, change and delete events; viewers only read", async () => {
    const a = owner.connect(boardId);
    open.push(a);
    await a.synced;
    const ev = { title: "定例会議", startsAt: "2026-12-15T01:00:00Z", endsAt: "2026-12-15T02:00:00Z", allDay: false, note: "議題: 予算" };
    expect((await viewer.req("POST", base(), ev)).status).toBe(403);
    const r = await editor.req("POST", base(), ev);
    expect(r.status).toBe(200);
    await until(() => a.events.some((e) => e.type === "calendar" && e.calendarId === "cal-1"));
    const id = r.json.event.id;
    expect((await editor.req("PUT", `${base()}/${id}`, { ...ev, title: "定例会議 (延長)", endsAt: "2026-12-15T03:00:00Z" })).status).toBe(200);
    const list = await viewer.req("GET", base() + range);
    expect(list.json.events).toHaveLength(1);
    expect(list.json.events[0]).toMatchObject({ title: "定例会議 (延長)", allDay: false });
    expect((await viewer.req("DELETE", `${base()}/${id}`)).status).toBe(403);
    expect((await editor.req("DELETE", `${base()}/${id}`)).status).toBe(200);
    expect((await viewer.req("GET", base() + range)).json.events).toHaveLength(0);
  });

  it("returns only events overlapping the requested range, and validates times", async () => {
    await editor.req("POST", base(), { title: "年末", startsAt: "2026-12-31T00:00:00Z", endsAt: "2027-01-02T00:00:00Z", allDay: true });
    await editor.req("POST", base(), { title: "来年", startsAt: "2027-02-01T00:00:00Z", endsAt: "2027-02-02T00:00:00Z", allDay: true });
    const list = await viewer.req("GET", base() + range);
    expect(list.json.events.map((e: { title: string }) => e.title)).toEqual(["年末"]);
    const bad = await editor.req("POST", base(), { title: "逆", startsAt: "2027-01-02T00:00:00Z", endsAt: "2027-01-01T00:00:00Z" });
    expect(bad.status).toBe(400);
  });

  it("exports a valid .ics file", async () => {
    const r = await viewer.req("GET", `/api/boards/${boardId}/calendars/cal-1/export.ics`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/calendar");
    const ics = r.json as unknown as string;
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics).toContain("X-WR-CALNAME:部会\\, 2026");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270102");
    expect(ics).toContain("SUMMARY:年末");
  });

  it("escapes and folds ICS text", () => {
    const long = "あ".repeat(40);
    const ics = toIcs("c", [{ id: "e", title: `a;b,c\\d\n${long}`, starts_at: new Date("2026-01-01T00:00:00Z"), ends_at: new Date("2026-01-01T01:00:00Z"), all_day: false, note: "" }]);
    expect(ics).toContain("SUMMARY:a\\;b\\,c\\\\d\\n"); // RFC 5545: ; , \ and newlines are escaped
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(ics).toContain("DTSTART:20260101T000000Z");
  });
});
