import ICAL from "ical.js";
/** In-process stand-ins for Google Calendar and a CalDAV server, for sync tests. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const body = async (req: IncomingMessage) => {
  let s = "";
  for await (const c of req) s += c;
  return s;
};
const listen = async (srv: Server) => {
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
};

// ---------------- Google ----------------

export interface GEvent {
  id: string;
  etag: string;
  status?: string;
  summary?: string;
  description?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
  updated: string;
  recurringEventId?: string;
  originalStartTime?: { date?: string; dateTime?: string };
  recurrence?: string[];
}

export class FakeGoogle {
  url = "";
  server!: Server;
  events = new Map<string, GEvent>();
  refreshTokenValid = true;
  accessTokens = new Set<string>();
  requests: string[] = [];
  /** push notification channels Google would call */
  channels = new Map<string, { address: string; token: string; resourceId: string }>();
  stopped: string[] = [];
  private n = 0;

  async start() {
    this.server = createServer(async (req, res) => {
      const u = new URL(req.url!, this.url);
      const json = (o: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
      this.requests.push(`${req.method} ${u.pathname}`);
      if (u.pathname === "/token") {
        const p = new URLSearchParams(await body(req));
        if (p.get("client_id") !== "gid" || p.get("client_secret") !== "gsecret") return json({ error: "invalid_client" }, 401);
        if (p.get("grant_type") === "authorization_code") {
          if (p.get("code") !== "good-code" || !p.get("code_verifier")) return json({ error: "invalid_grant" }, 400);
          return json({ access_token: this.token(), refresh_token: "rt-1", expires_in: 3600, token_type: "Bearer" });
        }
        if (p.get("grant_type") === "refresh_token") {
          if (!this.refreshTokenValid || p.get("refresh_token") !== "rt-1") return json({ error: "invalid_grant" }, 400);
          return json({ access_token: this.token(), expires_in: 3600, token_type: "Bearer" });
        }
        return json({ error: "unsupported_grant_type" }, 400);
      }
      if (!u.pathname.startsWith("/api/")) return json({}, 404);
      if (!this.accessTokens.has((req.headers.authorization ?? "").replace(/^Bearer /, ""))) return json({ error: { code: 401 } }, 401);
      const path = u.pathname.slice(4);
      if (path === "/calendars/primary/events/watch" && req.method === "POST") {
        const b = JSON.parse(await body(req));
        this.channels.set(b.id, { address: b.address, token: b.token, resourceId: `res-${b.id}` });
        return json({ kind: "api#channel", id: b.id, resourceId: `res-${b.id}`, expiration: String(Date.now() + Number(b.params?.ttl ?? 3600) * 1000) });
      }
      if (path === "/channels/stop" && req.method === "POST") {
        const b = JSON.parse(await body(req));
        this.stopped.push(b.id);
        this.channels.delete(b.id);
        return res.writeHead(204).end();
      }
      if (path === "/users/me/calendarList") return json({ items: [{ id: "me@example.com", summary: "私の予定", accessRole: "owner", primary: true }, { id: "holidays", summary: "祝日", accessRole: "reader" }] });
      if (path === "/calendars/primary") return json({ id: "me@example.com", summary: "私の予定" });
      if (path === "/calendars/primary/events" && req.method === "GET") {
        if (u.searchParams.get("singleEvents") !== "true") return json({ error: "need singleEvents" }, 400);
        return json({ items: this.listed().filter((e) => e.status !== "cancelled") });
      }
      const inst = /^\/calendars\/primary\/events\/([^/]+)\/instances$/.exec(path);
      if (inst && req.method === "GET") {
        const max = new Date(u.searchParams.get("timeMax") ?? "9999-01-01T00:00:00Z");
        const master = this.events.get(decodeURIComponent(inst[1]!));
        if (!master?.recurrence) return json({ error: { code: 404 } }, 404);
        return json({ items: this.expand(master).filter((e) => this.startOf(e.originalStartTime!) < max) });
      }
      if (path === "/calendars/primary/events" && req.method === "POST") {
        const e = JSON.parse(await body(req));
        const id = `g${++this.n}`;
        return json(this.put({ id, ...this.clean(e) } as GEvent));
      }
      const m = /^\/calendars\/primary\/events\/([^/]+)$/.exec(path);
      if (m) {
        const cur = this.events.get(decodeURIComponent(m[1]!)) ?? this.instance(decodeURIComponent(m[1]!));
        if (!cur || cur.status === "cancelled") return json({ error: { code: 404 } }, req.method === "DELETE" ? 410 : 404);
        if (req.method === "GET") return json(cur);
        const ifMatch = req.headers["if-match"];
        if (ifMatch && ifMatch !== cur.etag) return json({ error: { code: 412 } }, 412);
        if (req.method === "PATCH") return json(this.put({ ...cur, ...this.clean(JSON.parse(await body(req))) }));
        if (req.method === "DELETE") {
          // an occurrence of a series becomes a cancelled exception; anything else goes
          if (cur.recurringEventId && this.events.get(cur.recurringEventId)?.recurrence) this.put({ ...cur, status: "cancelled" });
          else this.events.delete(cur.id);
          return res.writeHead(204).end();
        }
      }
      json({ error: "not found" }, 404);
    });
    this.url = await listen(this.server);
    return this;
  }

  private token() {
    const t = `at-${++this.n}`;
    this.accessTokens.add(t);
    return t;
  }
  private clean(e: { summary?: string; description?: string; start?: { date?: string | null; dateTime?: string | null }; end?: { date?: string | null; dateTime?: string | null }; recurrence?: string[] }) {
    const strip = (x?: { date?: string | null; dateTime?: string | null }) => Object.fromEntries(Object.entries(x ?? {}).filter(([, v]) => v != null));
    const out: Record<string, unknown> = {};
    if (e.summary !== undefined) out.summary = e.summary;
    if (e.description !== undefined) out.description = e.description;
    if (e.start) out.start = strip(e.start);
    if (e.end) out.end = strip(e.end);
    if (e.recurrence) out.recurrence = e.recurrence;
    return out as Partial<GEvent>;
  }

  // ---- recurring series (singleEvents=true expands them, as Google does) ----

  startOf(t: { date?: string; dateTime?: string }) {
    return new Date(t.date ? `${t.date}T00:00:00Z` : t.dateTime!);
  }
  private stamp(d: Date, allDay: boolean) {
    return allDay ? d.toISOString().slice(0, 10).replace(/-/g, "") : d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  }
  /** Every occurrence of a master (cancelled ones included), exceptions applied. */
  expand(master: GEvent): GEvent[] {
    const rule = master.recurrence!.find((l) => l.startsWith("RRULE:"))!.slice(6);
    const allDay = !!master.start.date;
    const s0 = this.startOf(master.start);
    const len = this.startOf(master.end).getTime() - s0.getTime();
    const it = ICAL.Recur.fromString(rule).iterator(allDay ? ICAL.Time.fromDateString(master.start.date!) : ICAL.Time.fromJSDate(s0, true));
    const out: GEvent[] = [];
    for (let t = it.next(), n = 0; t && n < 500; t = it.next(), n++) {
      const s = allDay ? new Date(Date.UTC(t.year, t.month - 1, t.day)) : t.toJSDate();
      if (s.getFullYear() > new Date().getFullYear() + 2) break;
      const id = `${master.id}_${this.stamp(s, allDay)}`;
      const when = (d: Date) => (allDay ? { date: d.toISOString().slice(0, 10) } : { dateTime: d.toISOString() });
      const exception = this.events.get(id);
      out.push(
        exception ?? {
          id,
          etag: master.etag,
          summary: master.summary,
          description: master.description,
          start: when(s),
          end: when(new Date(s.getTime() + len)),
          updated: master.updated,
          recurringEventId: master.id,
          originalStartTime: when(s),
        },
      );
    }
    return out;
  }
  private instance(id: string): GEvent | undefined {
    const masterId = id.slice(0, id.lastIndexOf("_"));
    const master = this.events.get(masterId);
    return master?.recurrence ? this.expand(master).find((e) => e.id === id) : undefined;
  }
  /** What a singleEvents=true listing returns: plain events, and series expanded. */
  private listed(): GEvent[] {
    const out: GEvent[] = [];
    for (const e of this.events.values()) {
      if (e.recurrence) out.push(...this.expand(e));
      else if (e.recurringEventId && this.events.get(e.recurringEventId)?.recurrence) continue; // an exception: comes with its series
      else out.push(e);
    }
    return out;
  }

  /** Store (as if changed on Google): new etag and `updated`. */
  put(e: Omit<GEvent, "etag" | "updated"> & { updated?: string }): GEvent {
    const ev = { ...e, etag: `"${++this.n}"`, updated: e.updated ?? new Date().toISOString() } as GEvent;
    this.events.set(ev.id, ev);
    return ev;
  }

  endpoints() {
    return { auth: `${this.url}/auth`, token: `${this.url}/token`, api: `${this.url}/api` };
  }

  stop() {
    this.server.close();
  }
}

// ---------------- CalDAV ----------------

const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export class FakeCalDav {
  url = "";
  server!: Server;
  /** href → object */
  objects = new Map<string, { etag: string; ics: string }>();
  user = "apple@example.com";
  password = "abcd-efgh-ijkl-mnop";
  requests: string[] = [];
  private n = 0;
  readonly collection = "/cal/home/work/";

  async start() {
    this.server = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url!, this.url).pathname);
      this.requests.push(`${req.method} ${path}`);
      const auth = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
      if (auth !== `${this.user}:${this.password}`) return res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
      const text = await body(req);
      const ms = (responses: string) =>
        res
          .writeHead(207, { "content-type": "application/xml; charset=utf-8" })
          .end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`);
      const ok = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

      if (req.method === "PROPFIND") {
        if (path === "/") return ms(ok("/", "<d:current-user-principal><d:href>/principals/me/</d:href></d:current-user-principal>"));
        if (path === "/principals/me/") return ms(ok("/principals/me/", "<cal:calendar-home-set><d:href>/cal/home/</d:href></cal:calendar-home-set>"));
        const cal = (href: string, name: string, comp: string) =>
          ok(
            href,
            `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${name}</d:displayname><cal:supported-calendar-component-set><cal:comp name="${comp}"/></cal:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>`,
          );
        if (path === "/cal/home/") return ms(ok("/cal/home/", "<d:resourcetype><d:collection/></d:resourcetype>") + cal(this.collection, "仕事", "VEVENT") + cal("/cal/home/tasks/", "リマインダー", "VTODO"));
        if (path === this.collection) return ms(cal(this.collection, "仕事", "VEVENT"));
        return res.writeHead(404).end();
      }
      if (req.method === "REPORT" && path === this.collection) {
        if (!text.includes("calendar-query") || !text.includes("time-range")) return res.writeHead(400).end();
        return ms([...this.objects].map(([href, o]) => ok(href, `<d:getetag>${o.etag}</d:getetag><cal:calendar-data>${xmlEsc(o.ics)}</cal:calendar-data>`)).join(""));
      }
      if (!path.startsWith(this.collection)) return res.writeHead(404).end();
      const cur = this.objects.get(path);
      if (req.method === "GET") return cur ? res.writeHead(200, { etag: cur.etag, "content-type": "text/calendar" }).end(cur.ics) : res.writeHead(404).end();
      if (req.method === "PUT") {
        if (req.headers["if-none-match"] === "*" && cur) return res.writeHead(412).end();
        if (req.headers["if-match"] && req.headers["if-match"] !== cur?.etag) return res.writeHead(412).end();
        const etag = this.store(path, text);
        return res.writeHead(cur ? 204 : 201, { etag }).end();
      }
      if (req.method === "DELETE") {
        if (!cur) return res.writeHead(404).end();
        if (req.headers["if-match"] && req.headers["if-match"] !== cur.etag) return res.writeHead(412).end();
        this.objects.delete(path);
        return res.writeHead(204).end();
      }
      res.writeHead(405).end();
    });
    this.url = await listen(this.server);
    return this;
  }

  /** Store an object (as if changed on the server). */
  store(href: string, ics: string) {
    const etag = `"e${++this.n}"`;
    this.objects.set(href, { etag, ics });
    return etag;
  }

  stop() {
    this.server.close();
  }
}

export const vcal = (body: string) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//fake//EN", body.trim(), "END:VCALENDAR", ""].join("\r\n");
