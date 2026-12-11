import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CalDavProvider } from "../src/calsync/caldav.ts";
import { Client, startServer, until, type TestServer } from "./helpers.ts";
import { FakeCalDav, FakeGoogle, vcal } from "./fakes.ts";

let t: TestServer;
const google = new FakeGoogle();
const dav = new FakeCalDav();
const owner = new Client(null as never);
const viewer = new Client(null as never);
const editor = new Client(null as never);
let boardId = "";

// a week from now, at 10:00 UTC, so everything falls inside the sync window
const base = new Date(Math.floor(Date.now() / 86400_000) * 86400_000 + 7 * 86400_000 + 10 * 3600_000);
const at = (h: number) => new Date(base.getTime() + h * 3600_000);
const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

const events = async (c: Client, cal: string) =>
  (
    await c.req("GET", `/api/boards/${boardId}/calendars/${cal}/events?from=${encodeURIComponent(at(-48).toISOString())}&to=${encodeURIComponent(at(24 * 30).toISOString())}`)
  ).json.events as { id: string; title: string; note: string; source: string | null; series: boolean; startsAt: string }[];
const links = async (cal: string) => (await owner.req("GET", `/api/boards/${boardId}/calendars/${cal}/links`)).json.links;
const run = (linkId: string) => t.server.calendars.run(linkId);
/** GET without following the redirect */
const go = async (c: Client, path: string) => (await fetch(t.http + path, { redirect: "manual", headers: { cookie: c.cookie } })).headers.get("location");

beforeAll(async () => {
  await google.start();
  await dav.start();
  t = await startServer({ google: { clientId: "gid", clientSecret: "gsecret" }, googleEndpoints: google.endpoints(), allowPrivateFetch: true });
  for (const [c, n] of [[owner, "owner"], [viewer, "viewer"], [editor, "editor"]] as const) {
    Object.assign(c, { t });
    await c.signup(n);
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "予定のボード" })).json.board.id;
  for (const [c, role] of [[viewer, "viewer"], [editor, "editor"]] as const) {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role });
    await c.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  }
});
afterAll(async () => {
  await t.stop();
  google.stop();
  dav.stop();
});

describe("Google Calendar", () => {
  let linkId = "";

  it("connects through OAuth (PKCE, offline access) and pulls events, series occurrences read-only", async () => {
    google.put({ id: "dentist", summary: "歯医者", description: "保険証", start: { dateTime: at(0).toISOString() }, end: { dateTime: at(1).toISOString() } });
    google.put({ id: "weekly_1", recurringEventId: "weekly", summary: "定例", start: { dateTime: at(24).toISOString() }, end: { dateTime: at(25).toISOString() } });
    google.put({ id: "holiday", summary: "休み", start: { date: at(48).toISOString().slice(0, 10) }, end: { date: at(72).toISOString().slice(0, 10) } });

    expect((await viewer.req("POST", `/api/boards/${boardId}/calendars/gcal/links/google`, {})).status).toBe(403);
    const start = await owner.req("POST", `/api/boards/${boardId}/calendars/gcal/links/google`, { next: `/b/${boardId}` });
    const url = new URL(start.json.url);
    expect(url.origin + url.pathname).toBe(`${google.url}/auth`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "gid", access_type: "offline", code_challenge_method: "S256", redirect_uri: "http://localhost:3000/api/calendar/google/callback" });

    // someone else cannot finish this person's consent
    const cb = `/api/calendar/google/callback?state=${url.searchParams.get("state")}&code=good-code`;
    expect(await go(editor, cb)).toBe(`/b/${boardId}?calendar=wrong_user`);
    // (the state is single-use: start again)
    const again = new URL((await owner.req("POST", `/api/boards/${boardId}/calendars/gcal/links/google`, { next: `/b/${boardId}` })).json.url);
    expect(await go(owner, `/api/calendar/google/callback?state=${again.searchParams.get("state")}&code=good-code`)).toBe(`/b/${boardId}?calendar=linked`);

    const [l] = await links("gcal");
    expect(l).toMatchObject({ provider: "google", name: "Google: 私の予定", mine: true, privacyMode: "full" });
    expect(JSON.stringify(l)).not.toContain("rt-1"); // credentials never leave the server
    linkId = l.id;
    await run(linkId);
    const evs = await events(owner, "gcal");
    expect(evs.map((e) => [e.title, e.source, e.series])).toEqual([
      ["歯医者", "google", false],
      ["定例", "google", true],
      ["休み", "google", false],
    ]);
    const weekly = evs.find((e) => e.title === "定例")!;
    // one occurrence of a series can be changed: Google keeps it as an exception of that instance
    expect((await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${weekly.id}`, { title: "定例 (この回だけ)", startsAt: at(24).toISOString(), endsAt: at(26).toISOString() })).status).toBe(200);
    await run(linkId);
    expect(google.events.get("weekly_1")).toMatchObject({ summary: "定例 (この回だけ)", end: { dateTime: at(26).toISOString() } });
  });

  it("pushes board edits: create, change, delete", async () => {
    const made = await owner.req("POST", `/api/boards/${boardId}/calendars/gcal/events`, { title: "ボードで作成", startsAt: at(3).toISOString(), endsAt: at(4).toISOString(), note: "メモ" });
    await run(linkId);
    const g = [...google.events.values()].find((e) => e.summary === "ボードで作成")!;
    expect(g).toMatchObject({ description: "メモ", start: { dateTime: at(3).toISOString() } });

    await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${made.json.event.id}`, { title: "ボードで変更", startsAt: at(3).toISOString(), endsAt: at(5).toISOString(), allDay: false, note: "" });
    await run(linkId);
    expect(google.events.get(g.id)).toMatchObject({ summary: "ボードで変更", end: { dateTime: at(5).toISOString() } });

    await owner.req("DELETE", `/api/boards/${boardId}/calendars/gcal/events/${made.json.event.id}`);
    await run(linkId);
    expect(google.events.has(g.id)).toBe(false);
  });

  it("pushes on its own shortly after a board edit", async () => {
    t.config.calendarPushDelayMs = 20;
    try {
      await owner.req("POST", `/api/boards/${boardId}/calendars/gcal/events`, { title: "自動で送る", startsAt: at(6).toISOString(), endsAt: at(7).toISOString() });
      await until(() => [...google.events.values()].some((e) => e.summary === "自動で送る"));
      const made = (await events(owner, "gcal")).find((e) => e.title === "自動で送る")!;
      await owner.req("DELETE", `/api/boards/${boardId}/calendars/gcal/events/${made.id}`);
      await until(() => ![...google.events.values()].some((e) => e.summary === "自動で送る"));
    } finally {
      t.config.calendarPushDelayMs = -1;
    }
  });

  it("pulls changes and deletions made on Google", async () => {
    google.put({ ...google.events.get("dentist")!, summary: "歯医者 (時間変更)", start: { dateTime: at(2).toISOString() }, end: { dateTime: at(3).toISOString() } });
    google.events.delete("holiday");
    await run(linkId);
    const titles = (await events(owner, "gcal")).map((e) => e.title);
    expect(titles).toContain("歯医者 (時間変更)");
    expect(titles).not.toContain("休み");
  });

  it("settles a conflict by the newer change, and logs what lost", async () => {
    const dentist = (await events(owner, "gcal")).find((e) => e.title.startsWith("歯医者"))!;
    // changed here, then (later) on Google: Google wins
    await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${dentist.id}`, { title: "ボードの版", startsAt: at(2).toISOString(), endsAt: at(3).toISOString() });
    google.put({ ...google.events.get("dentist")!, summary: "Google の版", updated: new Date(Date.now() + 60_000).toISOString() });
    expect(await run(linkId)).toMatchObject({ conflicts: 1 });
    expect((await events(owner, "gcal")).find((e) => e.id === dentist.id)!.title).toBe("Google の版");

    // changed on Google earlier than here: the board wins
    google.put({ ...google.events.get("dentist")!, summary: "古い Google の版", updated: new Date(Date.now() - 3600_000).toISOString() });
    await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${dentist.id}`, { title: "新しいボードの版", startsAt: at(2).toISOString(), endsAt: at(3).toISOString() });
    await run(linkId);
    expect(google.events.get("dentist")!.summary).toBe("新しいボードの版");

    const log = await t.server.db.query<{ action: string }>("SELECT action FROM calendar_sync_log WHERE link_id = $1 ORDER BY id", [linkId]);
    expect(log.map((l) => l.action)).toEqual(["remote-over-local", "local-over-remote"]);
  });

  it("shows less to people who cannot edit, when asked to", async () => {
    await owner.req("PATCH", `/api/boards/${boardId}/calendars/gcal/links/${linkId}`, { privacyMode: "busy" });
    const v = await events(viewer, "gcal");
    expect(new Set(v.map((e) => e.title))).toEqual(new Set(["予定あり"]));
    expect(v.every((e) => e.note === "")).toBe(true);
    expect((await events(editor, "gcal")).some((e) => e.title === "新しいボードの版")).toBe(true);
    const ics = await viewer.req("GET", `/api/boards/${boardId}/calendars/gcal/export.ics`);
    expect(ics.json).not.toContain("新しいボードの版");
    await owner.req("PATCH", `/api/boards/${boardId}/calendars/gcal/links/${linkId}`, { privacyMode: "title" });
    expect((await events(viewer, "gcal")).find((e) => e.title === "新しいボードの版")!.note).toBe("");
    expect((await viewer.req("GET", `/api/boards/${boardId}/calendars/gcal/links`)).status).toBe(403);
  });

  it("stops with a message when Google withdraws access", async () => {
    google.refreshTokenValid = false;
    google.accessTokens.clear();
    expect(await run(linkId)).toBeNull();
    const [l] = await links("gcal");
    expect(l).toMatchObject({ status: "error" });
    expect(l.error).toMatch(/Google/);
    expect((await events(owner, "gcal")).length).toBeGreaterThan(0); // what we had stays readable
    google.refreshTokenValid = true;
    await run(linkId);
    expect((await links("gcal"))[0].status).toBe("ok");
  });

  it("changes or deletes this and all following occurrences (the series is split on Google)", async () => {
    google.put({
      id: "daily",
      summary: "朝会",
      start: { dateTime: at(24 * 10).toISOString(), timeZone: "Asia/Tokyo" } as { dateTime: string },
      end: { dateTime: at(24 * 10 + 1).toISOString() },
      recurrence: ["RRULE:FREQ=DAILY;COUNT=5"],
    });
    await run(linkId);
    const occ = (await events(owner, "gcal")).filter((e) => e.title === "朝会");
    expect(occ).toHaveLength(5);
    // from the 3rd on: new title, two hours later
    const r = await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${occ[2]!.id}?scope=following`, {
      title: "朝会 (時間変更)",
      startsAt: at(24 * 12 + 2).toISOString(),
      endsAt: at(24 * 12 + 3).toISOString(),
    });
    expect(r.status).toBe(200);
    expect(google.events.get("daily")!.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=2"]);
    const next = [...google.events.values()].find((e) => e.summary === "朝会 (時間変更)" && e.recurrence)!;
    expect(next.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=3"]);
    expect(next.start).toMatchObject({ dateTime: at(24 * 12 + 2).toISOString(), timeZone: "Asia/Tokyo" });
    const after = (await events(owner, "gcal")).filter((e) => e.title.startsWith("朝会"));
    expect(after.map((e) => [e.title, e.startsAt])).toEqual([
      ["朝会", at(24 * 10).toISOString()],
      ["朝会", at(24 * 11).toISOString()],
      ["朝会 (時間変更)", at(24 * 12 + 2).toISOString()],
      ["朝会 (時間変更)", at(24 * 13 + 2).toISOString()],
      ["朝会 (時間変更)", at(24 * 14 + 2).toISOString()],
    ]);
    // delete from the 4th on: the new series keeps one occurrence
    const del = await owner.req("DELETE", `/api/boards/${boardId}/calendars/gcal/events/${after[3]!.id}?scope=following`);
    expect(del.status).toBe(200);
    expect(google.events.get(next.id)!.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=1"]);
    expect((await events(owner, "gcal")).filter((e) => e.title.startsWith("朝会")).map((e) => e.title)).toEqual(["朝会", "朝会", "朝会 (時間変更)"]);
    // the first occurrence is the whole series: refused, with a clear message
    const first = await owner.req("PUT", `/api/boards/${boardId}/calendars/gcal/events/${after[0]!.id}?scope=following`, { title: "x", startsAt: at(1).toISOString(), endsAt: at(2).toISOString() });
    expect(first.status).toBe(502);
    expect(first.json.message).toMatch(/シリーズ全体/);
    // a single (non-recurring) event has no "following"
    const single = (await events(owner, "gcal")).find((e) => !e.series)!;
    expect((await owner.req("DELETE", `/api/boards/${boardId}/calendars/gcal/events/${single.id}?scope=following`)).status).toBe(400);
  });

  it("unlinking keeps single events as board events and drops series occurrences", async () => {
    expect((await owner.req("DELETE", `/api/boards/${boardId}/calendars/gcal/links/${linkId}`)).status).toBe(200);
    const evs = await events(owner, "gcal");
    expect(evs.map((e) => [e.title, e.source])).toEqual([["新しいボードの版", null]]);
  });
});

describe("CalDAV (iCloud and others)", () => {
  const creds = () => ({ url: `${dav.url}/`, username: dav.user, password: dav.password });
  let linkId = "";

  it("logs in, finds the event calendars, and refuses wrong passwords", async () => {
    const bad = await owner.req("POST", `/api/boards/${boardId}/calendars/dcal/links/caldav/discover`, { ...creds(), password: "wrong" });
    expect(bad.status).toBe(400);
    expect(bad.json.message).toMatch(/ログインを拒否/);
    const ok = await owner.req("POST", `/api/boards/${boardId}/calendars/dcal/links/caldav/discover`, creds());
    expect(ok.json.calendars).toEqual([{ url: `${dav.url}/cal/home/work/`, name: "仕事" }]);
  });

  it("links a calendar and reads its events (time zones included)", async () => {
    dav.store(
      `${dav.collection}trip.ics`,
      vcal(`BEGIN:VEVENT
UID:trip
DTSTAMP:20260101T000000Z
DTSTART;TZID=Asia/Tokyo:${icsTime(at(9)).slice(0, -1)}
DTEND;TZID=Asia/Tokyo:${icsTime(at(10)).slice(0, -1)}
SUMMARY:出張
LOCATION:大阪
END:VEVENT`),
    );
    const r = await owner.req("POST", `/api/boards/${boardId}/calendars/dcal/links/caldav`, { ...creds(), calendarUrl: `${dav.url}/cal/home/work/` });
    expect(r.status).toBe(200);
    linkId = r.json.id;
    await run(linkId);
    const [e] = await events(owner, "dcal");
    expect(e).toMatchObject({ title: "出張", source: "caldav" });
    expect(e!.startsAt).toBe(at(0).toISOString()); // 19:00 in Tokyo = 10:00 UTC
    expect((await links("dcal"))[0]).toMatchObject({ name: `127.0.0.1: 仕事`, status: "ok" });
  });

  it("writes board events as calendar objects and edits them in place", async () => {
    await owner.req("POST", `/api/boards/${boardId}/calendars/dcal/events`, { title: "ボードから", startsAt: at(30).toISOString(), endsAt: at(31).toISOString() });
    await run(linkId);
    const created = [...dav.objects.entries()].find(([, o]) => o.ics.includes("SUMMARY:ボードから"));
    expect(created).toBeTruthy();

    const trip = (await events(owner, "dcal")).find((e) => e.title === "出張")!;
    await owner.req("PUT", `/api/boards/${boardId}/calendars/dcal/events/${trip.id}`, { title: "出張 (延長)", startsAt: at(0).toISOString(), endsAt: at(5).toISOString() });
    await run(linkId);
    const obj = dav.objects.get(`${dav.collection}trip.ics`)!;
    expect(obj.ics).toContain("SUMMARY:出張 (延長)");
    expect(obj.ics).toContain("LOCATION:大阪"); // untouched properties survive
  });

  it("picks up changes made on the server", async () => {
    const href = `${dav.collection}trip.ics`;
    dav.store(href, dav.objects.get(href)!.ics.replace("出張 (延長)", "出張 (中止)"));
    dav.store(
      `${dav.collection}new.ics`,
      vcal(`BEGIN:VEVENT
UID:new
DTSTAMP:20260101T000000Z
DTSTART;VALUE=DATE:${at(72).toISOString().slice(0, 10).replace(/-/g, "")}
SUMMARY:記念日
END:VEVENT`),
    );
    await run(linkId);
    const titles = (await events(owner, "dcal")).map((e) => e.title);
    expect(titles).toEqual(expect.arrayContaining(["出張 (中止)", "記念日", "ボードから"]));
  });

  it("changes or deletes one occurrence of a series (RECURRENCE-ID override, EXDATE)", async () => {
    const day = (h: number) => icsTime(at(h)).slice(0, -1);
    dav.store(
      `${dav.collection}weekly.ics`,
      vcal(`BEGIN:VEVENT
UID:weekly
DTSTAMP:20260101T000000Z
DTSTART;TZID=Asia/Tokyo:${day(9 + 24 * 3)}
DTEND;TZID=Asia/Tokyo:${day(10 + 24 * 3)}
RRULE:FREQ=WEEKLY;COUNT=3
SUMMARY:週次
END:VEVENT`),
    );
    await run(linkId);
    const occ = (await events(owner, "dcal")).filter((e) => e.title === "週次");
    expect(occ).toHaveLength(3);
    expect(occ.every((e) => e.series)).toBe(true);
    await owner.req("PUT", `/api/boards/${boardId}/calendars/dcal/events/${occ[1]!.id}`, { title: "週次 (祝日のため変更)", startsAt: at(24 * 10 + 2).toISOString(), endsAt: at(24 * 10 + 3).toISOString() });
    await owner.req("DELETE", `/api/boards/${boardId}/calendars/dcal/events/${occ[2]!.id}`);
    await run(linkId);
    const ics = dav.objects.get(`${dav.collection}weekly.ics`)!.ics;
    expect(ics).toContain("RECURRENCE-ID;TZID=Asia/Tokyo:");
    expect(ics).toContain("SUMMARY:週次 (祝日のため変更)");
    expect(ics).toContain("EXDATE;TZID=Asia/Tokyo:");
    // the board reads back the same thing from the server
    await run(linkId);
    const after = (await events(owner, "dcal")).filter((e) => e.title.startsWith("週次")).map((e) => e.title);
    expect(after).toEqual(["週次", "週次 (祝日のため変更)"]);
  });

  it("changes this and all following occurrences on CalDAV (UNTIL on the old series, a new object for the rest)", async () => {
    const day = (h: number) => icsTime(at(h)).slice(0, -1);
    dav.store(
      `${dav.collection}open.ics`,
      vcal(`BEGIN:VEVENT
UID:open
DTSTAMP:20260101T000000Z
DTSTART;TZID=Asia/Tokyo:${day(9 + 24 * 20)}
DTEND;TZID=Asia/Tokyo:${day(10 + 24 * 20)}
RRULE:FREQ=DAILY
SUMMARY:日次
END:VEVENT`),
    );
    await run(linkId);
    const occ = (await events(owner, "dcal")).filter((e) => e.title === "日次");
    expect(occ.length).toBeGreaterThan(3);
    const r = await owner.req("PUT", `/api/boards/${boardId}/calendars/dcal/events/${occ[2]!.id}?scope=following`, {
      title: "日次 (新)",
      startsAt: at(24 * 22).toISOString(),
      endsAt: at(24 * 22 + 1).toISOString(),
    });
    expect(r.status).toBe(200);
    expect(dav.objects.get(`${dav.collection}open.ics`)!.ics).toMatch(/RRULE:FREQ=DAILY;UNTIL=\d{8}T\d{6}Z/);
    const created = [...dav.objects.values()].find((o) => o.ics.includes("SUMMARY:日次 (新)"))!;
    expect(created.ics).toContain("RRULE:FREQ=DAILY");
    expect(created.ics).toMatch(/DTSTART;TZID=Asia\/Tokyo:/);
    const titles = (await events(owner, "dcal")).filter((e) => e.title.startsWith("日次")).map((e) => e.title);
    expect(titles.slice(0, 3)).toEqual(["日次", "日次", "日次 (新)"]);
    expect(titles.filter((t) => t === "日次")).toHaveLength(2);
  });

  it("never lets a CalDAV address reach private networks in production", async () => {
    const p = new CalDavProvider({ url: `${dav.url}/`, username: dav.user, password: dav.password }, false);
    await expect(p.calendars()).rejects.toThrow(/接続できません/);
  });

  it("stops syncing when the person who connected it can no longer edit", async () => {
    const r = await editor.req("POST", `/api/boards/${boardId}/calendars/ecal/links/caldav`, { ...creds(), calendarUrl: `${dav.url}/cal/home/work/` });
    const eLink = r.json.id;
    const members = (await owner.req("GET", `/api/boards/${boardId}/members`)).json.members as { id: string; displayName: string }[];
    const ed = members.find((m) => m.displayName === "editor")!;
    expect((await owner.req("PATCH", `/api/boards/${boardId}/members/${ed.id}`, { role: "viewer" })).status).toBe(200);
    expect(await run(eLink)).toBeNull();
    expect((await links("ecal"))[0]).toMatchObject({ status: "disconnected" });
  });
});
