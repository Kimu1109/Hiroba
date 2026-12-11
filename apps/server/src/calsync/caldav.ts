/**
 * CalDAV (RFC 4791) with HTTP Basic auth: iCloud (Apple ID + app-specific
 * password), Nextcloud, Fastmail, Radicale...
 *
 * The server address is typed in by a user, so every request goes through
 * net.ts (public addresses only, checked redirects) and stays on the origin
 * that discovery ended up on.
 */
import { XMLParser } from "fast-xml-parser";
import { safeRequest, type Response } from "../net.ts";
import { randomUUID } from "node:crypto";
import { editCalendarObject, editOccurrence, newCalendarObject, readEvents, removeOccurrence, splitSeries } from "./ics.ts";

/** "<href>#<recurrence id>" for one occurrence of a series, else just the href */
const splitId = (id: string): [string, string | null] => {
  const i = id.indexOf("#");
  return i < 0 ? [id, null] : [id.slice(0, i), id.slice(i + 1)];
};
import { clampFields, RemoteAuthError, RemoteConflict, RemoteError, type EventFields, type Provider, type RemoteCalendar, type RemoteEvent } from "./types.ts";

export const ICLOUD_URL = "https://caldav.icloud.com/";

export interface CalDavCredentials {
  /** where discovery starts (e.g. https://caldav.icloud.com/) */
  url: string;
  username: string;
  password: string;
}

const xml = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ["response", "propstat", "comp", "href", "privilege"].includes(name),
});

type Prop = Record<string, unknown>;
interface DavResponse {
  href: string;
  props: Prop;
}


const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const hrefText = (h: unknown): string => {
  const v = Array.isArray(h) ? h[0] : h;
  return typeof v === "string" ? v : typeof v === "object" && v && "#text" in v ? String((v as { "#text": unknown })["#text"]) : "";
};
const textOf = (v: unknown): string => (typeof v === "string" ? v : typeof v === "object" && v && "#text" in v ? String((v as { "#text": unknown })["#text"]) : "");

export class CalDavProvider implements Provider {
  private readonly origin: string;

  constructor(
    private readonly creds: CalDavCredentials,
    private readonly allowPrivate = false,
  ) {
    this.origin = new URL(creds.url).origin;
  }

  private async req(method: string, url: string, opts: { depth?: string; body?: string; headers?: Record<string, string>; maxBytes?: number } = {}): Promise<Response> {
    const u = new URL(url, this.origin);
    let r: Response;
    try {
      r = await safeRequest(u.href, {
        method,
        allowPrivate: this.allowPrivate,
        maxBytes: opts.maxBytes ?? 16 * 1024 * 1024,
        timeoutMs: 20_000,
        body: opts.body,
        headers: {
          authorization: `Basic ${Buffer.from(`${this.creds.username}:${this.creds.password}`).toString("base64")}`,
          ...(opts.depth !== undefined ? { depth: opts.depth } : {}),
          ...(opts.body !== undefined && !opts.headers?.["content-type"] ? { "content-type": "application/xml; charset=utf-8" } : {}),
          ...opts.headers,
        },
      });
    } catch (e) {
      throw new RemoteError(`CalDAV サーバーに接続できません: ${(e as Error).message}`);
    }
    if (r.status === 401 || r.status === 403) throw new RemoteAuthError("CalDAV サーバーがログインを拒否しました (ユーザー名・パスワードを確認してください)");
    if (r.truncated) throw new RemoteError("CalDAV の応答が大きすぎます");
    return r;
  }

  private multistatus(r: Response, what: string): DavResponse[] {
    if (r.status !== 207) throw new RemoteError(`${what}: HTTP ${r.status}`);
    let doc: { multistatus?: { response?: { href?: unknown; propstat?: { prop?: Prop; status?: string }[] }[] } };
    try {
      doc = xml.parse(r.body.toString("utf8"));
    } catch {
      throw new RemoteError(`${what}: XML を読めません`);
    }
    return (doc.multistatus?.response ?? []).map((x) => ({
      href: new URL(hrefText(x.href), r.url).href,
      props: Object.assign({}, ...(x.propstat ?? []).filter((p) => !p.status || / 200 /.test(p.status)).map((p) => p.prop ?? {})),
    }));
  }

  private propfind(url: string, depth: string, props: string) {
    return this.req("PROPFIND", url, {
      depth,
      body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"><d:prop>${props}</d:prop></d:propfind>`,
    });
  }

  private sameOrigin(url: string) {
    if (new URL(url).origin !== this.origin && !this.allowPrivate) {
      // iCloud moves each account to its own host (pXX-caldav.icloud.com): follow that, but only within the same site
      const a = new URL(url).hostname.split(".").slice(-2).join(".");
      const b = new URL(this.origin).hostname.split(".").slice(-2).join(".");
      if (a !== b) throw new RemoteError("CalDAV サーバーが別のサイトを指しています");
    }
    return url;
  }

  /** principal → calendar home → calendars that hold events */
  async calendars(): Promise<RemoteCalendar[]> {
    const p0 = this.multistatus(await this.propfind(this.creds.url, "0", "<d:current-user-principal/><c:calendar-home-set/>"), "principal");
    let home = hrefText((p0[0]?.props["calendar-home-set"] as Prop | undefined)?.href);
    if (!home) {
      const principal = hrefText((p0[0]?.props["current-user-principal"] as Prop | undefined)?.href);
      if (!principal) throw new RemoteError("CalDAV サーバーからアカウント情報を取得できません (URL を確認してください)");
      const purl = this.sameOrigin(new URL(principal, p0[0]!.href).href);
      const p1 = this.multistatus(await this.propfind(purl, "0", "<c:calendar-home-set/>"), "calendar home");
      home = new URL(hrefText((p1[0]?.props["calendar-home-set"] as Prop | undefined)?.href), purl).href;
    } else home = new URL(home, p0[0]!.href).href;
    this.sameOrigin(home);
    const list = this.multistatus(await this.propfind(home, "1", "<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/>"), "calendars");
    return list
      .filter((x) => typeof x.props.resourcetype === "object" && x.props.resourcetype !== null && "calendar" in (x.props.resourcetype as Prop))
      .filter((x) => {
        const comps = ((x.props["supported-calendar-component-set"] as Prop | undefined)?.comp ?? []) as { "@name"?: string }[];
        return !comps.length || comps.some((c) => c["@name"]?.toUpperCase() === "VEVENT");
      })
      .map((x) => {
        const privs = JSON.stringify(x.props["current-user-privilege-set"] ?? "");
        const readOnly = !!x.props["current-user-privilege-set"] && !/"(write|write-content|all)"/.test(privs);
        return { id: x.href, name: textOf(x.props.displayname) || decodeURIComponent(new URL(x.href).pathname.split("/").filter(Boolean).pop() ?? "カレンダー"), readOnly };
      });
  }

  async list(calendarId: string, from: Date, to: Date): Promise<RemoteEvent[]> {
    const r = await this.req("REPORT", this.sameOrigin(calendarId), {
      depth: "1",
      body: `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icsTime(from)}" end="${icsTime(to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
    });
    const out: RemoteEvent[] = [];
    for (const x of this.multistatus(r, "events")) {
      const data = textOf(x.props["calendar-data"]);
      if (!data) continue;
      out.push(...this.toRemote(x.href, textOf(x.props.getetag), data, from, to));
    }
    return out;
  }

  private toRemote(href: string, etag: string, ics: string, from: Date, to: Date): RemoteEvent[] {
    let evs;
    try {
      evs = readEvents(ics, from, to);
    } catch {
      return []; // one unreadable object must not stop the whole calendar
    }
    return evs.map((e) => ({
      id: e.recurrenceId ? `${href}#${e.recurrenceId}` : href,
      etag,
      ...clampFields(e),
      updated: e.updated,
      recurring: e.recurring,
    }));
  }

  private async fetchObject(href: string): Promise<{ etag: string; ics: string } | null> {
    const r = await this.req("GET", this.sameOrigin(href), { headers: { accept: "text/calendar" } });
    if (r.status === 404 || r.status === 410) return null;
    if (r.status !== 200) throw new RemoteError(`get event: HTTP ${r.status}`);
    return { etag: String(r.headers.etag ?? ""), ics: r.body.toString("utf8") };
  }

  async get(_calendarId: string, id: string): Promise<RemoteEvent | null> {
    const [href, rid] = splitId(id);
    const o = await this.fetchObject(href);
    if (!o) return null;
    // a long window: the series may have started years ago
    const evs = this.toRemote(href, o.etag, o.ics, new Date(Date.now() - 20 * 365 * 86400_000), new Date(Date.now() + 20 * 365 * 86400_000));
    return (rid ? evs.find((e) => e.id === id) : evs[0]) ?? null;
  }

  private async etagOf(href: string, r: Response) {
    const h = r.headers.etag;
    if (h) return String(h);
    return (await this.fetchObject(href))?.etag ?? "";
  }

  async create(calendarId: string, uid: string, e: EventFields) {
    const base = this.sameOrigin(calendarId.endsWith("/") ? calendarId : `${calendarId}/`);
    const href = new URL(`${encodeURIComponent(uid.replace(/[^\w.-]/g, "-"))}.ics`, base).href;
    const r = await this.req("PUT", href, { body: newCalendarObject(uid, e), headers: { "content-type": "text/calendar; charset=utf-8", "if-none-match": "*" } });
    if (r.status !== 201 && r.status !== 204 && r.status !== 200) throw new RemoteError(`create event: HTTP ${r.status}`);
    return { id: href, etag: await this.etagOf(href, r), updated: new Date() };
  }

  async update(_calendarId: string, id: string, etag: string | null, e: EventFields) {
    const [href, rid] = splitId(id);
    const cur = await this.fetchObject(href);
    if (!cur) throw new RemoteConflict("deleted on the server");
    // one occurrence: the etag covers the whole series, which a sibling occurrence may just have changed; only whole-event edits compare it
    if (!rid && etag && cur.etag && cur.etag !== etag) throw new RemoteConflict("changed on the server");
    const r = await this.req("PUT", href, {
      body: rid ? editOccurrence(cur.ics, rid, e) : editCalendarObject(cur.ics, e),
      headers: { "content-type": "text/calendar; charset=utf-8", ...(cur.etag ? { "if-match": cur.etag } : {}) },
    });
    if (r.status === 412) throw new RemoteConflict("changed on the server");
    if (r.status !== 201 && r.status !== 204 && r.status !== 200) throw new RemoteError(`update event: HTTP ${r.status}`);
    return { etag: await this.etagOf(href, r), updated: new Date() };
  }

  async remove(_calendarId: string, id: string, etag: string | null) {
    const [href, rid] = splitId(id);
    if (rid) {
      // one occurrence goes: the series gets an EXDATE
      const cur = await this.fetchObject(href);
      if (!cur) return;
      const r = await this.req("PUT", href, {
        body: removeOccurrence(cur.ics, rid),
        headers: { "content-type": "text/calendar; charset=utf-8", ...(cur.etag ? { "if-match": cur.etag } : {}) },
      });
      if (r.status === 412) throw new RemoteConflict("changed on the server");
      if (r.status < 200 || r.status >= 300) throw new RemoteError(`delete occurrence: HTTP ${r.status}`);
      return;
    }
    const r = await this.req("DELETE", this.sameOrigin(id), { headers: etag ? { "if-match": etag } : {} });
    if (r.status === 412) throw new RemoteConflict("changed on the server");
    if (r.status === 404 || r.status === 410) return;
    if (r.status < 200 || r.status >= 300) throw new RemoteError(`delete event: HTTP ${r.status}`);
  }

  async splitSeries(calendarId: string, id: string, replacement: EventFields | null) {
    const [href, rid] = splitId(id);
    if (!rid) throw new RemoteError("繰り返しの予定ではありません");
    const cur = await this.fetchObject(href);
    if (!cur) throw new RemoteConflict("deleted on the server");
    let parts;
    try {
      parts = splitSeries(cur.ics, rid, replacement, `${randomUUID()}@hiroba`);
    } catch (e) {
      throw new RemoteError((e as Error).message.includes("whole series") ? "最初の回からの変更は、元のカレンダーでシリーズ全体を変更してください" : (e as Error).message);
    }
    const r = await this.req("PUT", href, { body: parts.head, headers: { "content-type": "text/calendar; charset=utf-8", ...(cur.etag ? { "if-match": cur.etag } : {}) } });
    if (r.status === 412) throw new RemoteConflict("changed on the server");
    if (r.status < 200 || r.status >= 300) throw new RemoteError(`split series: HTTP ${r.status}`);
    if (parts.tail) {
      const base = this.sameOrigin(calendarId.endsWith("/") ? calendarId : `${calendarId}/`);
      const next = new URL(`${randomUUID()}.ics`, base).href;
      const c = await this.req("PUT", next, { body: parts.tail, headers: { "content-type": "text/calendar; charset=utf-8", "if-none-match": "*" } });
      if (c.status < 200 || c.status >= 300) throw new RemoteError(`new series: HTTP ${c.status}`);
    }
  }

  /** Does `url` name a calendar collection this account can read? */
  async checkCalendar(url: string): Promise<string> {
    const x = this.multistatus(await this.propfind(this.sameOrigin(url), "0", "<d:resourcetype/><d:displayname/>"), "calendar")[0];
    if (!x || typeof x.props.resourcetype !== "object" || !x.props.resourcetype || !("calendar" in (x.props.resourcetype as Prop))) throw new RemoteError("カレンダーではありません");
    return textOf(x.props.displayname) || "カレンダー";
  }
}


