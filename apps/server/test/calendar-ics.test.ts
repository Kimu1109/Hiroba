/** iCal URLs, .ics import and event colours (M8, D60). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
let site: Server;
let base = "";
const owner = new Client(null as never);
const viewer = new Client(null as never);
let boardId = "";
const cal = "cal1";
const day = (offset: number) => new Date(Date.now() + offset * 86400_000);
const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
let feed = "";

beforeAll(async () => {
  const start = day(2);
  feed = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "X-WR-CALNAME:学校行事",
    "BEGIN:VEVENT",
    "UID:sports@example",
    `DTSTART;VALUE=DATE:${ymd(day(5))}`,
    `DTEND;VALUE=DATE:${ymd(day(6))}`,
    "SUMMARY:運動会",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:club@example",
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(new Date(start.getTime() + 3600_000))}`,
    "RRULE:FREQ=WEEKLY;COUNT=3",
    "SUMMARY:部活",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  site = createServer((req, res) => {
    if (req.url === "/school.ics") return res.writeHead(200, { "content-type": "text/calendar" }).end(feed);
    if (req.url === "/not-ics") return res.writeHead(200).end("<html>");
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  t = await startServer({ allowPrivateFetch: true });
  Object.assign(owner, { t });
  Object.assign(viewer, { t });
  await owner.signup("owner");
  await viewer.signup("viewer");
  boardId = (await owner.req("POST", "/api/boards", { title: "予定" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
  await viewer.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
});
afterAll(async () => {
  site.close();
  await t.stop();
});

const events = async (c: Client) =>
  (await c.req("GET", `/api/boards/${boardId}/calendars/${cal}/events?from=${day(-1).toISOString()}&to=${day(60).toISOString()}`)).json.events as {
    id: string;
    title: string;
    color: string | null;
    readOnly: boolean;
    source: string | null;
  }[];

describe("iCal URLs", () => {
  it("are checked when added and named after the calendar", async () => {
    expect((await owner.req("POST", `/api/boards/${boardId}/calendars/${cal}/links/ics`, { url: `${base}/not-ics` })).status).toBe(400);
    expect((await viewer.req("POST", `/api/boards/${boardId}/calendars/${cal}/links/ics`, { url: `${base}/school.ics` })).status).toBe(403);
    const r = await owner.req("POST", `/api/boards/${boardId}/calendars/${cal}/links/ics`, { url: `${base}/school.ics` });
    expect(r.status).toBe(200);
    await t.server.calendars.run(r.json.id);
    const links = (await owner.req("GET", `/api/boards/${boardId}/calendars/${cal}/links`)).json.links;
    expect(links[0]).toMatchObject({ provider: "ics", name: "iCal: 学校行事", status: "ok" });
    expect(JSON.stringify(links)).not.toContain("school.ics"); // the URL is never shown
  });

  it("bring their events in, recurring ones expanded, read-only on the board", async () => {
    const list = await events(owner);
    expect(list.filter((e) => e.title === "部活")).toHaveLength(3);
    expect(list.find((e) => e.title === "運動会")).toMatchObject({ readOnly: true, source: "ics" });
    const one = list.find((e) => e.title === "運動会")!;
    const put = await owner.req("PUT", `/api/boards/${boardId}/calendars/${cal}/events/${one.id}`, { title: "x", startsAt: day(5).toISOString(), endsAt: day(6).toISOString() });
    expect(put.status).toBe(400);
    expect(put.json.error).toBe("read_only");
    expect((await owner.req("DELETE", `/api/boards/${boardId}/calendars/${cal}/events/${one.id}`)).status).toBe(400);
  });

  it("follow the feed when it changes", async () => {
    feed = feed.replace("SUMMARY:運動会", "SUMMARY:運動会 (雨天延期)");
    const link = (await owner.req("GET", `/api/boards/${boardId}/calendars/${cal}/links`)).json.links[0];
    await t.server.calendars.run(link.id);
    expect((await events(owner)).some((e) => e.title === "運動会 (雨天延期)")).toBe(true);
  });

  it("never receive new board events (they stay on the board)", async () => {
    const r = await owner.req("POST", `/api/boards/${boardId}/calendars/${cal}/events`, { title: "打ち合わせ", startsAt: day(3).toISOString(), endsAt: day(3).toISOString() });
    expect(r.status).toBe(200);
    expect(r.json.event).toMatchObject({ source: null, readOnly: false });
  });
});

describe("event colours", () => {
  it("come from the event, else its linked calendar", async () => {
    const link = (await owner.req("GET", `/api/boards/${boardId}/calendars/${cal}/links`)).json.links[0];
    expect((await owner.req("PATCH", `/api/boards/${boardId}/calendars/${cal}/links/${link.id}`, { color: "green" })).status).toBe(200);
    expect((await events(owner)).find((e) => e.title.startsWith("運動会"))!.color).toBe("green");
    const mine = (await events(owner)).find((e) => e.title === "打ち合わせ")!;
    const put = await owner.req("PUT", `/api/boards/${boardId}/calendars/${cal}/events/${mine.id}`, { title: "打ち合わせ", startsAt: day(3).toISOString(), endsAt: day(3).toISOString(), color: "red" });
    expect(put.json.event.color).toBe("red");
    expect((await owner.req("PUT", `/api/boards/${boardId}/calendars/${cal}/events/${mine.id}`, { title: "x", startsAt: day(3).toISOString(), endsAt: day(3).toISOString(), color: "#ff0000" })).status).toBe(400);
    expect((await events(viewer)).find((e) => e.title === "打ち合わせ")!.color).toBe("red");
  });
});

describe(".ics import", () => {
  it("copies a file's events into the calendar as board events", async () => {
    const f = new FormData();
    f.append("file", new Blob([feed.replace(/UID:/g, "UID:copy-")], { type: "text/calendar" }), "school.ics");
    expect((await viewer.req("POST", `/api/boards/${boardId}/calendars/cal2/import`, f)).status).toBe(403);
    const g = new FormData();
    g.append("file", new Blob([feed], { type: "text/calendar" }), "school.ics");
    const r = await owner.req("POST", `/api/boards/${boardId}/calendars/cal2/import`, g);
    expect(r.json.imported).toBe(4);
    const list = (await owner.req("GET", `/api/boards/${boardId}/calendars/cal2/events?from=${day(-1).toISOString()}&to=${day(60).toISOString()}`)).json.events;
    expect(list).toHaveLength(4);
    expect(list.every((e: { readOnly: boolean }) => !e.readOnly)).toBe(true);
  });
});

describe("unlinking an iCal URL", () => {
  it("removes its events", async () => {
    const link = (await owner.req("GET", `/api/boards/${boardId}/calendars/${cal}/links`)).json.links[0];
    await owner.req("DELETE", `/api/boards/${boardId}/calendars/${cal}/links/${link.id}`);
    const list = await events(owner);
    expect(list.map((e) => e.title)).toEqual(["打ち合わせ"]);
  });
});
