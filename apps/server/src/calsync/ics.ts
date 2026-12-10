/**
 * iCalendar (RFC 5545) for CalDAV: read events (with time zones and recurring
 * series expanded into a window), write new ones, and edit existing ones in
 * place so properties Hiroba does not know (alarms, attendees, location...)
 * survive a round trip.
 */
import ICAL from "ical.js";

export interface IcsEvent {
  uid: string;
  /** set for one occurrence of a recurring series (ISO date-time or date) */
  recurrenceId: string | null;
  title: string;
  note: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  updated: Date | null;
  recurring: boolean;
}

export interface EventFields {
  title: string;
  note: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}

/** occurrences kept per series, and occurrences looked at (a daily series from long ago walks up to the window) */
const MAX_OCCURRENCES = 1000;
const MAX_STEPS = 50_000;

/** UTC instant of a wall-clock time in an IANA zone (used when the file has no VTIMEZONE for it). */
export function wallToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): Date {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return new Date(Date.UTC(y, mo - 1, d, h, mi, s)); // unknown zone (e.g. a Windows name): take it as UTC
  }
  const offset = (ms: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - ms;
  };
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = wall - offset(wall);
  guess = wall - offset(guess); // second pass settles DST edges
  return new Date(guess);
}

function toDate(t: ICAL.Time, tzid: string | null): Date {
  if (t.isDate) return new Date(Date.UTC(t.year, t.month - 1, t.day));
  const zone = t.zone?.tzid;
  if (zone === "UTC" || (zone && zone !== "floating" && ICAL.TimezoneService.has(zone))) return t.toJSDate();
  return tzid ? wallToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, tzid) : new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second));
}

const text = (c: ICAL.Component, name: string) => {
  const v = c.getFirstPropertyValue(name);
  return typeof v === "string" ? v : v == null ? "" : String(v);
};
const tzidOf = (c: ICAL.Component, prop: string) => (c.getFirstProperty(prop)?.getParameter("tzid") as string | undefined) ?? null;
const updatedOf = (c: ICAL.Component) => {
  const v = (c.getFirstPropertyValue("last-modified") ?? c.getFirstPropertyValue("dtstamp")) as ICAL.Time | null;
  return v instanceof ICAL.Time ? toDate(v, null) : null;
};

/** Every VTIMEZONE in the file becomes known to ical.js (they are tiny). */
function registerZones(cal: ICAL.Component) {
  for (const z of cal.getAllSubcomponents("vtimezone")) {
    const id = text(z, "tzid");
    if (id && !ICAL.TimezoneService.has(id)) ICAL.TimezoneService.register(z);
  }
}

/** Events of one calendar object resource that touch [from, to). */
export function readEvents(ics: string, from: Date, to: Date): IcsEvent[] {
  const cal = new ICAL.Component(ICAL.parse(ics));
  registerZones(cal);
  const vevents = cal.getAllSubcomponents("vevent");
  const masters = vevents.filter((v) => !v.hasProperty("recurrence-id"));
  const overrides = vevents.filter((v) => v.hasProperty("recurrence-id"));
  const out: IcsEvent[] = [];

  for (const m of masters) {
    const ev = new ICAL.Event(m, { exceptions: overrides.filter((o) => text(o, "uid") === text(m, "uid")) });
    const startTz = tzidOf(m, "dtstart");
    if (!ev.isRecurring()) {
      const start = ev.startDate;
      const end = ev.endDate ?? start;
      const allDay = start.isDate;
      const startsAt = toDate(start, startTz);
      let endsAt = toDate(end, tzidOf(m, "dtend") ?? startTz);
      if (allDay && endsAt <= startsAt) endsAt = new Date(startsAt.getTime() + 86400_000); // DTEND omitted: one day
      if (endsAt < startsAt) endsAt = startsAt;
      if (startsAt < to && endsAt > from)
        out.push({ uid: ev.uid, recurrenceId: null, title: ev.summary ?? "", note: ev.description ?? "", startsAt, endsAt, allDay, updated: updatedOf(m), recurring: false });
      continue;
    }
    const it = ev.iterator();
    let kept = 0;
    for (let steps = 0, next = it.next(); next && kept < MAX_OCCURRENCES && steps < MAX_STEPS; next = it.next(), steps++) {
      const d = ev.getOccurrenceDetails(next);
      const item = d.item.component;
      const tz = tzidOf(item, "dtstart") ?? startTz;
      const startsAt = toDate(d.startDate, tz);
      if (startsAt >= to) break;
      const endsAt = toDate(d.endDate, tzidOf(item, "dtend") ?? tz);
      if (endsAt <= from) continue;
      kept++;
      out.push({
        uid: ev.uid,
        recurrenceId: d.recurrenceId.toString(),
        title: d.item.summary ?? "",
        note: d.item.description ?? "",
        startsAt,
        endsAt: endsAt < startsAt ? startsAt : endsAt,
        allDay: d.startDate.isDate,
        updated: updatedOf(item),
        recurring: true,
      });
    }
  }
  return out;
}

const utcTime = (d: Date) => ICAL.Time.fromJSDate(d, true);
const dateOnly = (d: Date) => ICAL.Time.fromData({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), isDate: true });

function setFields(v: ICAL.Component, e: EventFields) {
  v.updatePropertyWithValue("summary", e.title);
  if (e.note) v.updatePropertyWithValue("description", e.note);
  else v.removeAllProperties("description");
  v.removeAllProperties("dtstart");
  v.removeAllProperties("dtend");
  v.removeAllProperties("duration");
  v.addPropertyWithValue("dtstart", e.allDay ? dateOnly(e.startsAt) : utcTime(e.startsAt));
  v.addPropertyWithValue("dtend", e.allDay ? dateOnly(e.endsAt) : utcTime(e.endsAt));
  const now = utcTime(new Date());
  v.updatePropertyWithValue("dtstamp", now);
  v.updatePropertyWithValue("last-modified", now);
}

/** A new calendar object resource holding one event. */
export function newCalendarObject(uid: string, e: EventFields): string {
  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", "-//Hiroba//Board Calendar//JA");
  cal.updatePropertyWithValue("version", "2.0");
  const v = new ICAL.Component("vevent");
  v.updatePropertyWithValue("uid", uid);
  setFields(v, e);
  cal.addSubcomponent(v);
  return cal.toString();
}

/** Change a single (non-recurring) event in place, keeping everything else in the file. */
export function editCalendarObject(ics: string, e: EventFields): string {
  const cal = new ICAL.Component(ICAL.parse(ics));
  const v = cal.getAllSubcomponents("vevent").find((x) => !x.hasProperty("recurrence-id"));
  if (!v) throw new Error("no event in calendar object");
  setFields(v, e);
  const seq = Number(v.getFirstPropertyValue("sequence") ?? 0);
  v.updatePropertyWithValue("sequence", seq + 1);
  return cal.toString();
}

/** The series (master VEVENT) and, if any, the override for one occurrence. */
function seriesParts(cal: ICAL.Component, recurrenceId: string) {
  const vevents = cal.getAllSubcomponents("vevent");
  const master = vevents.find((x) => !x.hasProperty("recurrence-id"));
  if (!master) throw new Error("no recurring event in calendar object");
  const override = vevents.find((x) => {
    const v = x.getFirstPropertyValue("recurrence-id");
    return v instanceof ICAL.Time && v.toString() === recurrenceId;
  });
  return { master, override };
}

/** RECURRENCE-ID / EXDATE value for an occurrence, in the same form (zone, date or date-time) as the series' DTSTART. */
function occurrenceProperty(name: string, master: ICAL.Component, recurrenceId: string) {
  const start = master.getFirstProperty("dtstart")!;
  const prop = new ICAL.Property(name);
  const t = ICAL.Time.fromString(recurrenceId, null);
  const tzid = start.getParameter("tzid") as string | undefined;
  if (tzid && !t.isDate) prop.setParameter("tzid", tzid);
  prop.setValue(t);
  return prop;
}

/** Change one occurrence of a series: an override VEVENT (RECURRENCE-ID) carrying the new fields. */
export function editOccurrence(ics: string, recurrenceId: string, e: EventFields): string {
  const cal = new ICAL.Component(ICAL.parse(ics));
  registerZones(cal);
  const { master, override } = seriesParts(cal, recurrenceId);
  let v = override;
  if (!v) {
    v = new ICAL.Component("vevent");
    v.updatePropertyWithValue("uid", text(master, "uid"));
    v.addProperty(occurrenceProperty("recurrence-id", master, recurrenceId));
    for (const name of ["location", "categories", "class", "transp"]) {
      const p = master.getFirstProperty(name);
      if (p) v.addProperty(ICAL.Property.fromString(p.toICALString()));
    }
    cal.addSubcomponent(v);
  }
  setFields(v, e);
  v.updatePropertyWithValue("sequence", Number(v.getFirstPropertyValue("sequence") ?? master.getFirstPropertyValue("sequence") ?? 0) + 1);
  return cal.toString();
}

/** Delete one occurrence of a series: EXDATE on the series, and its override (if any) goes. */
export function removeOccurrence(ics: string, recurrenceId: string): string {
  const cal = new ICAL.Component(ICAL.parse(ics));
  registerZones(cal);
  const { master, override } = seriesParts(cal, recurrenceId);
  if (override) cal.removeSubcomponent(override);
  master.addProperty(occurrenceProperty("exdate", master, recurrenceId));
  master.updatePropertyWithValue("last-modified", utcTime(new Date()));
  return cal.toString();
}

