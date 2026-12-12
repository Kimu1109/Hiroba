/**
 * A read-only iCal (.ics) URL (M8, D60): holidays, school events, any public
 * calendar feed. Fetched with the SSRF rules, expanded like CalDAV events,
 * never written to.
 */
import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { safeRequest } from "../net.ts";
import { readEvents } from "./ics.ts";
import { RemoteError, type Provider, type RemoteCalendar, type RemoteEvent } from "./types.ts";

export interface IcsUrlCredentials {
  url: string;
}

export const MAX_ICS_BYTES = 5 * 1024 * 1024;
export const MAX_ICS_EVENTS = 5000;

/** webcal:// is the same address over https. */
export const icsHttpUrl = (u: string) => u.trim().replace(/^webcals?:\/\//i, "https://");

/** Fetch and check a calendar file; returns its text. */
export async function fetchIcs(url: string, allowPrivate: boolean): Promise<string> {
  const target = icsHttpUrl(url);
  if (!/^https:\/\//i.test(target) && !allowPrivate) throw new RemoteError("iCal の URL は https (または webcal) にしてください");
  let r;
  try {
    r = await safeRequest(target, { maxBytes: MAX_ICS_BYTES, timeoutMs: 20_000, allowPrivate });
  } catch (e) {
    throw new RemoteError(`iCal を取得できません: ${(e as Error).message}`);
  }
  if (r.status !== 200) throw new RemoteError(`iCal を取得できません (HTTP ${r.status})`);
  if (r.truncated) throw new RemoteError("iCal のファイルが大きすぎます (5MB まで)");
  const text = r.body.toString("utf8");
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new RemoteError("iCal (.ics) のファイルではありません");
  return text;
}

/** The calendar's own name (X-WR-CALNAME), if it has one. */
export function icsName(text: string): string | null {
  try {
    const comp = new ICAL.Component(ICAL.parse(text));
    const n = comp.getFirstPropertyValue("x-wr-calname");
    return typeof n === "string" && n.trim() ? n.trim().slice(0, 100) : null;
  } catch {
    return null;
  }
}

const readOnly = () => new RemoteError("iCal の URL のカレンダーは読み取り専用です。元のカレンダーで変更してください");

export class IcsUrlProvider implements Provider {
  constructor(
    private readonly creds: IcsUrlCredentials,
    private readonly allowPrivate: boolean,
  ) {}

  async calendars(): Promise<RemoteCalendar[]> {
    return [{ id: "ics", name: "iCal", readOnly: true }];
  }

  async list(_calendarId: string, from: Date, to: Date): Promise<RemoteEvent[]> {
    const text = await fetchIcs(this.creds.url, this.allowPrivate);
    let events;
    try {
      events = readEvents(text, from, to);
    } catch (e) {
      throw new RemoteError(`iCal を読めません: ${(e as Error).message}`);
    }
    return events.slice(0, MAX_ICS_EVENTS).map((e) => {
      const id = e.recurrenceId ? `${e.uid}#${e.recurrenceId}` : e.uid;
      // no per-event version in a feed: a hash of what we show tells changes apart
      const etag = createHash("sha256").update(JSON.stringify([e.title, e.note, e.startsAt, e.endsAt, e.allDay])).digest("hex").slice(0, 32);
      return { ...e, id, etag, updated: e.updated };
    });
  }

  async get(calendarId: string, id: string): Promise<RemoteEvent | null> {
    const all = await this.list(calendarId, new Date(Date.now() - 400 * 86400_000), new Date(Date.now() + 800 * 86400_000));
    return all.find((e) => e.id === id) ?? null;
  }

  async create(): Promise<never> {
    throw readOnly();
  }
  async update(): Promise<never> {
    throw readOnly();
  }
  async remove(): Promise<never> {
    throw readOnly();
  }
  async splitSeries(): Promise<never> {
    throw readOnly();
  }
}
