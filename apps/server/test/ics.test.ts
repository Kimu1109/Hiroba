import { describe, expect, it } from "vitest";
import { editCalendarObject, editOccurrence, newCalendarObject, readEvents, removeOccurrence, splitSeries, wallToUtc } from "../src/calsync/ics.ts";

const wrap = (body: string) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", body.trim(), "END:VCALENDAR", ""].join("\r\n");
const from = new Date("2026-01-01T00:00:00Z");
const to = new Date("2027-01-01T00:00:00Z");

describe("reading iCalendar", () => {
  it("converts a time zone without a VTIMEZONE (IANA name) to UTC", () => {
    const evs = readEvents(
      wrap(`BEGIN:VEVENT
UID:a1
DTSTAMP:20261201T000000Z
LAST-MODIFIED:20261202T030405Z
DTSTART;TZID=Asia/Tokyo:20261224T190000
DTEND;TZID=Asia/Tokyo:20261224T210000
SUMMARY:忘年会\\, 二次会あり
DESCRIPTION:駅前\\n集合
END:VEVENT`),
      from,
      to,
    );
    expect(evs).toEqual([
      {
        uid: "a1", recurrenceId: null, title: "忘年会, 二次会あり", note: "駅前\n集合", allDay: false, recurring: false,
        startsAt: new Date("2026-12-24T10:00:00Z"), endsAt: new Date("2026-12-24T12:00:00Z"), updated: new Date("2026-12-02T03:04:05Z"),
      },
    ]);
  });

  it("uses the VTIMEZONE in the file", () => {
    const evs = readEvents(
      wrap(`BEGIN:VTIMEZONE
TZID:Custom/Plus9
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:+0900
TZOFFSETTO:+0900
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:a2
DTSTAMP:20261201T000000Z
DTSTART;TZID=Custom/Plus9:20260601T090000
DURATION:PT30M
SUMMARY:朝会
END:VEVENT`),
      from,
      to,
    );
    expect(evs[0]).toMatchObject({ startsAt: new Date("2026-06-01T00:00:00Z"), endsAt: new Date("2026-06-01T00:30:00Z") });
  });

  it("reads all-day events, with or without DTEND", () => {
    const evs = readEvents(
      wrap(`BEGIN:VEVENT
UID:d1
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20260505
DTEND;VALUE=DATE:20260507
SUMMARY:連休
END:VEVENT
BEGIN:VEVENT
UID:d2
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20260510
SUMMARY:一日
END:VEVENT`),
      from,
      to,
    );
    expect(evs.map((e) => [e.uid, e.allDay, e.startsAt.toISOString(), e.endsAt.toISOString()])).toEqual([
      ["d1", true, "2026-05-05T00:00:00.000Z", "2026-05-07T00:00:00.000Z"],
      ["d2", true, "2026-05-10T00:00:00.000Z", "2026-05-11T00:00:00.000Z"],
    ]);
  });

  it("expands a series in the window, honouring EXDATE and moved occurrences", () => {
    const evs = readEvents(
      wrap(`BEGIN:VEVENT
UID:r1
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261201T100000
DTEND;TZID=Asia/Tokyo:20261201T110000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=Asia/Tokyo:20261208T100000
SUMMARY:定例
END:VEVENT
BEGIN:VEVENT
UID:r1
DTSTAMP:20261201T000000Z
RECURRENCE-ID;TZID=Asia/Tokyo:20261215T100000
DTSTART;TZID=Asia/Tokyo:20261215T150000
DTEND;TZID=Asia/Tokyo:20261215T160000
SUMMARY:定例 (時間変更)
END:VEVENT`),
      from,
      to,
    );
    expect(evs.map((e) => [e.title, e.startsAt.toISOString(), e.recurring])).toEqual([
      ["定例", "2026-12-01T01:00:00.000Z", true],
      ["定例 (時間変更)", "2026-12-15T06:00:00.000Z", true],
      ["定例", "2026-12-22T01:00:00.000Z", true],
    ]);
    expect(new Set(evs.map((e) => e.recurrenceId)).size).toBe(3);
  });

  it("stops at the end of the window for endless series", () => {
    const evs = readEvents(
      wrap(`BEGIN:VEVENT
UID:daily
DTSTAMP:20261201T000000Z
DTSTART:20200101T000000Z
DTEND:20200101T010000Z
RRULE:FREQ=DAILY
SUMMARY:毎日
END:VEVENT`),
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-08T00:00:00Z"),
    );
    expect(evs.length).toBe(7);
  });

  it("handles DST in IANA zones", () => {
    expect(wallToUtc(2026, 7, 1, 12, 0, 0, "America/New_York").toISOString()).toBe("2026-07-01T16:00:00.000Z");
    expect(wallToUtc(2026, 1, 1, 12, 0, 0, "America/New_York").toISOString()).toBe("2026-01-01T17:00:00.000Z");
    expect(wallToUtc(2026, 1, 1, 12, 0, 0, "Not/AZone").toISOString()).toBe("2026-01-01T12:00:00.000Z");
  });
});

describe("writing iCalendar", () => {
  const fields = { title: "打ち合わせ; 第1回", note: "資料: A, B", startsAt: new Date("2026-12-24T10:00:00Z"), endsAt: new Date("2026-12-24T11:00:00Z"), allDay: false };

  it("round-trips a new event", () => {
    const ics = newCalendarObject("u-1@hiroba", fields);
    expect(ics).toContain("UID:u-1@hiroba");
    expect(ics).toContain("SUMMARY:打ち合わせ\\; 第1回");
    expect(readEvents(ics, from, to)[0]).toMatchObject({ uid: "u-1@hiroba", title: fields.title, note: fields.note, startsAt: fields.startsAt, endsAt: fields.endsAt, allDay: false });
  });

  it("edits in place and keeps unknown properties", () => {
    const original = wrap(`BEGIN:VEVENT
UID:keep
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261224T190000
DURATION:PT2H
SUMMARY:old
LOCATION:会議室A
SEQUENCE:3
BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-PT15M
DESCRIPTION:reminder
END:VALARM
END:VEVENT`);
    const edited = editCalendarObject(original, { ...fields, allDay: true, startsAt: new Date("2026-12-25T00:00:00Z"), endsAt: new Date("2026-12-26T00:00:00Z") });
    expect(edited).toContain("LOCATION:会議室A");
    expect(edited).toContain("BEGIN:VALARM");
    expect(edited).toContain("SEQUENCE:4");
    expect(edited).not.toContain("DURATION");
    expect(readEvents(edited, from, to)[0]).toMatchObject({ title: fields.title, allDay: true, startsAt: new Date("2026-12-25T00:00:00Z"), endsAt: new Date("2026-12-26T00:00:00Z") });
  });
});

describe("changing one occurrence of a series", () => {
  const series = wrap(`BEGIN:VEVENT
UID:s1
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261201T100000
DTEND;TZID=Asia/Tokyo:20261201T110000
RRULE:FREQ=WEEKLY;COUNT=3
SUMMARY:定例
LOCATION:会議室B
END:VEVENT`);
  const occ = (ics: string) => readEvents(ics, from, to).map((e) => [e.title, e.startsAt.toISOString()]);

  it("moves and renames one occurrence, leaving the others", () => {
    const [, second] = readEvents(series, from, to);
    const edited = editOccurrence(series, second!.recurrenceId!, { title: "定例 (延期)", note: "", startsAt: new Date("2026-12-09T05:00:00Z"), endsAt: new Date("2026-12-09T06:00:00Z"), allDay: false });
    expect(edited).toMatch(/RECURRENCE-ID;TZID=Asia\/Tokyo:20261208T100000/);
    expect(edited).toContain("LOCATION:会議室B");
    expect(occ(edited)).toEqual([
      ["定例", "2026-12-01T01:00:00.000Z"],
      ["定例 (延期)", "2026-12-09T05:00:00.000Z"],
      ["定例", "2026-12-15T01:00:00.000Z"],
    ]);
    // editing the same occurrence again changes that override, not a second one
    const again = editOccurrence(edited, second!.recurrenceId!, { title: "定例 (再延期)", note: "", startsAt: new Date("2026-12-10T05:00:00Z"), endsAt: new Date("2026-12-10T06:00:00Z"), allDay: false });
    expect(again.match(/RECURRENCE-ID/g)).toHaveLength(1);
    expect(occ(again)[1]).toEqual(["定例 (再延期)", "2026-12-10T05:00:00.000Z"]);
  });

  it("deletes one occurrence with EXDATE (and drops its override)", () => {
    const [, second] = readEvents(series, from, to);
    const edited = editOccurrence(series, second!.recurrenceId!, { title: "x", note: "", startsAt: new Date("2026-12-09T05:00:00Z"), endsAt: new Date("2026-12-09T06:00:00Z"), allDay: false });
    const removed = removeOccurrence(edited, second!.recurrenceId!);
    expect(removed).not.toContain("RECURRENCE-ID");
    expect(removed).toMatch(/EXDATE;TZID=Asia\/Tokyo:20261208T100000/);
    expect(occ(removed).map(([t]) => t)).toEqual(["定例", "定例"]);
  });

  it("works for all-day series", () => {
    const days = wrap(`BEGIN:VEVENT
UID:d
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20261201
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:当番
END:VEVENT`);
    const [, mid] = readEvents(days, from, to);
    const removed = removeOccurrence(days, mid!.recurrenceId!);
    expect(removed).toContain("EXDATE;VALUE=DATE:20261202");
    expect(readEvents(removed, from, to)).toHaveLength(2);
  });
});

describe("changing this and all following occurrences", () => {
  const titles = (ics: string) => readEvents(ics, from, to).map((e) => [e.title, e.startsAt.toISOString()]);

  it("splits a counted series: the old one keeps what came before, the new one the rest", () => {
    const series = wrap(`BEGIN:VEVENT
UID:c
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261201T100000
DTEND;TZID=Asia/Tokyo:20261201T110000
RRULE:FREQ=WEEKLY;COUNT=4
SUMMARY:定例
LOCATION:会議室B
END:VEVENT`);
    const occ = readEvents(series, from, to);
    const { head, tail } = splitSeries(series, occ[2]!.recurrenceId!, { title: "定例 (新)", note: "", startsAt: new Date("2026-12-15T05:00:00Z"), endsAt: new Date("2026-12-15T06:00:00Z"), allDay: false }, "new-uid");
    expect(head).toContain("COUNT=2");
    expect(titles(head)).toEqual([
      ["定例", "2026-12-01T01:00:00.000Z"],
      ["定例", "2026-12-08T01:00:00.000Z"],
    ]);
    expect(tail).toContain("UID:new-uid");
    expect(tail).toContain("COUNT=2");
    expect(tail).toContain("LOCATION:会議室B");
    expect(tail).toMatch(/DTSTART;TZID=Asia\/Tokyo:20261215T140000/); // same zone: keeps its local time across DST changes
    expect(titles(tail!)).toEqual([
      ["定例 (新)", "2026-12-15T05:00:00.000Z"],
      ["定例 (新)", "2026-12-22T05:00:00.000Z"],
    ]);
  });

  it("ends an open series just before the split (UNTIL in UTC), and can delete the rest", () => {
    const series = wrap(`BEGIN:VEVENT
UID:o
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261201T100000
DTEND;TZID=Asia/Tokyo:20261201T110000
RRULE:FREQ=DAILY
SUMMARY:朝会
END:VEVENT
BEGIN:VEVENT
UID:o
DTSTAMP:20261201T000000Z
RECURRENCE-ID;TZID=Asia/Tokyo:20261205T100000
DTSTART;TZID=Asia/Tokyo:20261205T120000
DTEND;TZID=Asia/Tokyo:20261205T130000
SUMMARY:朝会 (移動)
END:VEVENT`);
    const occ = readEvents(series, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-10T00:00:00Z"));
    const { head, tail } = splitSeries(series, occ[3]!.recurrenceId!, null, "unused");
    expect(tail).toBeNull();
    expect(head).toContain("UNTIL=20261204T005959Z");
    expect(head).not.toContain("RECURRENCE-ID"); // the moved occurrence after the split goes with the rest
    expect(readEvents(head, new Date("2026-12-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z")).map((e) => e.startsAt.toISOString())).toEqual([
      "2026-12-01T01:00:00.000Z",
      "2026-12-02T01:00:00.000Z",
      "2026-12-03T01:00:00.000Z",
    ]);
  });

  it("works for all-day series", () => {
    const series = wrap(`BEGIN:VEVENT
UID:a
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20261201
RRULE:FREQ=WEEKLY
SUMMARY:当番
END:VEVENT`);
    const occ = readEvents(series, from, new Date("2026-12-31T00:00:00Z"));
    const { head, tail } = splitSeries(series, occ[1]!.recurrenceId!, { title: "当番 (交代)", note: "", startsAt: new Date("2026-12-08T00:00:00Z"), endsAt: new Date("2026-12-09T00:00:00Z"), allDay: true }, "n");
    expect(head).toContain("UNTIL=20261207");
    expect(readEvents(tail!, from, new Date("2026-12-31T00:00:00Z")).map((e) => [e.title, e.allDay, e.startsAt.toISOString().slice(0, 10)])).toEqual([
      ["当番 (交代)", true, "2026-12-08"],
      ["当番 (交代)", true, "2026-12-15"],
      ["当番 (交代)", true, "2026-12-22"],
      ["当番 (交代)", true, "2026-12-29"],
    ]);
  });

  it("refuses to split at the first occurrence (that is the whole series)", () => {
    const series = wrap(`BEGIN:VEVENT
UID:f
DTSTAMP:20261201T000000Z
DTSTART:20261201T010000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:x
END:VEVENT`);
    const occ = readEvents(series, from, to);
    expect(() => splitSeries(series, occ[0]!.recurrenceId!, null, "u")).toThrow(/whole series/);
  });
});

