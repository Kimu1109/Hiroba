import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, type TestServer } from "./helpers.ts";
import { FakeGoogle } from "./fakes.ts";

let t: TestServer;
const google = new FakeGoogle();
const owner = new Client(null as never);
let boardId = "";
let linkId = "";
const at = (h: number) => new Date(Date.now() + 86400_000 + h * 3600_000);
const notify = (headers: Record<string, string>) => fetch(`${t.http}/api/calendar/google/notify`, { method: "POST", headers });
const titles = async () =>
  ((await owner.req("GET", `/api/boards/${boardId}/calendars/cal/events?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(at(48).toISOString())}`)).json.events as { title: string }[]).map((e) => e.title);

beforeAll(async () => {
  await google.start();
  t = await startServer({ google: { clientId: "gid", clientSecret: "gsecret" }, googleEndpoints: google.endpoints(), googleWebhooks: true });
  Object.assign(owner, { t });
  await owner.signup("owner");
  boardId = (await owner.req("POST", "/api/boards", { title: "通知" })).json.board.id;
  const url = new URL((await owner.req("POST", `/api/boards/${boardId}/calendars/cal/links/google`, {})).json.url);
  await fetch(`${t.http}/api/calendar/google/callback?state=${url.searchParams.get("state")}&code=good-code`, { redirect: "manual", headers: { cookie: owner.cookie } });
  linkId = (await owner.req("GET", `/api/boards/${boardId}/calendars/cal/links`)).json.links[0].id;
  await t.server.calendars.run(linkId);
});
afterAll(async () => {
  await t.stop();
  google.stop();
});

describe("Google push notifications", () => {
  it("opens a channel to this server after the first sync", () => {
    expect(google.channels.size).toBe(1);
    const [ch] = [...google.channels.values()];
    expect(ch!.address).toBe("http://localhost:3000/api/calendar/google/notify");
    expect(ch!.token.length).toBeGreaterThan(20);
  });

  it("pulls when Google says something changed, and ignores calls it cannot prove", async () => {
    const [[id, ch]] = [...google.channels.entries()];
    google.put({ id: "new1", summary: "通知で届いた予定", start: { dateTime: at(1).toISOString() }, end: { dateTime: at(2).toISOString() } });
    // no CSRF header needed, but a wrong token or unknown channel does nothing
    expect((await notify({ "x-goog-channel-id": id!, "x-goog-channel-token": "forged", "x-goog-resource-state": "exists" })).status).toBe(200);
    expect((await notify({ "x-goog-channel-id": "nope", "x-goog-channel-token": ch!.token, "x-goog-resource-state": "exists" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await titles()).toEqual([]);
    expect((await notify({ "x-goog-channel-id": id!, "x-goog-channel-token": ch!.token, "x-goog-resource-state": "exists" })).status).toBe(200);
    for (let i = 0; i < 100 && !(await titles()).includes("通知で届いた予定"); i++) await new Promise((r) => setTimeout(r, 50));
    expect(await titles()).toEqual(["通知で届いた予定"]);
  });

  it("renews a channel before it runs out, stopping the old one", async () => {
    const [old] = [...google.channels.keys()];
    await t.server.db.query("UPDATE calendar_links SET watch_expires_at = now() + interval '1 hour' WHERE id = $1", [linkId]);
    await t.server.calendars.run(linkId);
    expect(google.stopped).toContain(old);
    expect(google.channels.size).toBe(1);
    expect([...google.channels.keys()][0]).not.toBe(old);
  });

  it("stops the channel when the calendar is unlinked", async () => {
    const [current] = [...google.channels.keys()];
    await owner.req("DELETE", `/api/boards/${boardId}/calendars/cal/links/${linkId}`);
    expect(google.stopped).toContain(current);
    expect(google.channels.size).toBe(0);
  });
});
