/**
 * Board calendars: one per calendar widget (calendar id = widget id).
 * View: anyone who can view the board. Edit: editors and the owner.
 * Changes are pushed as a "calendar changed" hint; clients refetch their range.
 * Calendars linked to Google / CalDAV (calendar-links.ts) sync both ways:
 * board edits are marked dirty and pushed by calsync/engine.ts.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess } from "../access.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";
import type { CalendarSync } from "../calsync/engine.ts";
import { clampFields, type EventFields } from "../calsync/types.ts";
import { readEvents } from "../calsync/ics.ts";
import { MAX_ICS_BYTES } from "../calsync/ics-url.ts";
import { HUE_IDS } from "@hiroba/shared";

const params = z.object({ id: z.string().min(1).max(64), calId: z.string().regex(/^[\w-]{1,64}$/) });
const eventBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    allDay: z.boolean().default(false),
    note: z.string().max(2000).default(""),
    /** one of the 8 colours (M8); null: the calendar's (or the linked calendar's) colour */
    color: z.enum(HUE_IDS).nullable().optional(),
  })
  .refine((e) => new Date(e.endsAt) >= new Date(e.startsAt), "終了は開始より後にしてください");

interface Row {
  id: string;
  title: string;
  starts_at: Date;
  ends_at: Date;
  all_day: boolean;
  note: string;
  link_id?: string | null;
  recurring?: boolean;
  provider?: string | null;
  privacy_mode?: string | null;
  color?: string | null;
  link_color?: string | null;
  [k: string]: unknown;
}
const toJson = (r: Row) => ({
  id: r.id,
  title: r.title,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  allDay: r.all_day,
  note: r.note,
  /** "google" / "caldav" when it comes from (or goes to) an external calendar */
  source: r.provider ?? null,
  /** one occurrence of an external recurring series: changes here affect that occurrence only */
  series: !!r.recurring,
  /** the event's colour (M8): its own, else its linked calendar's */
  color: r.color ?? r.link_color ?? null,
  /** from a read-only iCal URL: not editable on the board */
  readOnly: r.provider === "ics",
});
/** Linked calendars may show less to people who cannot edit (D6): title only, or just "busy". */
const masked = (r: Row): Row =>
  r.privacy_mode === "busy" ? { ...r, title: "予定あり", note: "" } : r.privacy_mode === "title" ? { ...r, note: "" } : r;

export function calendarRoutes(app: FastifyInstance, db: Db, sync: Sync, cal: CalendarSync) {
  /** the link new board events go to: the calendar's first working link */
  const primaryLink = async (boardId: string, calId: string) =>
    (await db.one<{ id: string }>(
      "SELECT id FROM calendar_links WHERE board_id = $1 AND calendar_id = $2 AND status <> 'disconnected' AND provider <> 'ics' ORDER BY created_at LIMIT 1",
      [boardId, calId],
    ))?.id ?? null;

  async function access(boardId: string, userId: string | null, edit: boolean) {
    const a = await boardAccess(db, boardId, userId);
    if (!a) fail(404, "not_found");
    if (edit && (!userId || !atLeast(a!.role, "editor"))) fail(403, "forbidden", "予定を編集する権限がありません");
    return a!;
  }

  /** events from a read-only iCal URL cannot be changed on the board */
  async function refuseReadOnly(eventId: string) {
    const r = await db.one<{ provider: string | null }>("SELECT l.provider FROM calendar_events e LEFT JOIN calendar_links l ON l.id = e.link_id WHERE e.id = $1", [eventId]);
    if (r?.provider === "ics") fail(400, "read_only", "iCal の URL から読み込んだ予定は変更できません。元のカレンダーで変更してください");
  }

  /** ?scope=following: this occurrence of an external series and all after it */
  const scopeOf = (req: { query: unknown }) => parse(z.object({ scope: z.enum(["this", "following"]).default("this") }), req.query ?? {}).scope;
  async function following(boardId: string, calId: string, eventId: string, replacement: EventFields | null) {
    const row = await db.one<{ recurring: boolean }>("SELECT recurring FROM calendar_events WHERE id = $1 AND board_id = $2 AND calendar_id = $3 AND deleted_at IS NULL", [eventId, boardId, calId]);
    if (!row) fail(404, "not_found");
    if (!row!.recurring) fail(400, "not_recurring", "繰り返しの予定ではありません");
    try {
      await cal.splitSeries(eventId, replacement);
    } catch (e) {
      fail(502, "split_failed", (e as Error).message || "外部カレンダーで変更できませんでした");
    }
    sync.broadcast(boardId, { type: "calendar", calendarId: calId });
  }

  app.get("/api/boards/:id/calendars/:calId/events", async (req) => {
    const { id, calId } = parse(params, req.params);
    const q = parse(z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) }), req.query);
    const a = await access(id, req.user?.id ?? null, false);
    const rows = await db.query<Row>(
      `SELECT e.*, l.provider, l.privacy_mode, l.color AS link_color FROM calendar_events e LEFT JOIN calendar_links l ON l.id = e.link_id
        WHERE e.board_id = $1 AND e.calendar_id = $2 AND e.deleted_at IS NULL
          AND e.starts_at < $4 AND e.ends_at > $3 ORDER BY e.starts_at LIMIT 500`,
      [id, calId, q.from, q.to],
    );
    const full = !!req.user && atLeast(a.role, "editor");
    return { events: rows.map((r) => toJson(full ? r : masked(r))) };
  });

  app.post("/api/boards/:id/calendars/:calId/events", async (req) => {
    const { id, calId } = parse(params, req.params);
    const e = parse(eventBody, req.body);
    await access(id, req.user?.id ?? null, true);
    const link = await primaryLink(id, calId);
    const [row] = await db.query<Row>(
      `INSERT INTO calendar_events (id, board_id, calendar_id, title, starts_at, ends_at, all_day, note, created_by, updated_by, link_id, dirty, color)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12) RETURNING *`,
      [newId(), id, calId, e.title, e.startsAt, e.endsAt, e.allDay, e.note, req.user!.id, link, !!link, e.color ?? null],
    );
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    if (link) cal.kick(link);
    return { event: toJson(row!) };
  });

  app.put("/api/boards/:id/calendars/:calId/events/:eventId", async (req) => {
    const { id, calId, eventId } = parse(params.extend({ eventId: z.string().min(1).max(64) }), req.params);
    const e = parse(eventBody, req.body);
    await access(id, req.user?.id ?? null, true);
    await refuseReadOnly(eventId);
    if (scopeOf(req) === "following") {
      await following(id, calId, eventId, { title: e.title, note: e.note, startsAt: new Date(e.startsAt), endsAt: new Date(e.endsAt), allDay: e.allDay });
      return { ok: true };
    }
    const [row] = await db.query<Row>(
      `UPDATE calendar_events SET title = $4, starts_at = $5, ends_at = $6, all_day = $7, note = $8, updated_by = $9, updated_at = now(),
              dirty = link_id IS NOT NULL, color = CASE WHEN $10 THEN $11 ELSE color END
        WHERE id = $1 AND board_id = $2 AND calendar_id = $3 AND deleted_at IS NULL RETURNING *`,
      [eventId, id, calId, e.title, e.startsAt, e.endsAt, e.allDay, e.note, req.user!.id, e.color !== undefined, e.color ?? null],
    );
    if (!row) fail(404, "not_found");
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    if (row!.link_id) cal.kick(row!.link_id);
    return { event: toJson(row!) };
  });

  app.delete("/api/boards/:id/calendars/:calId/events/:eventId", async (req) => {
    const { id, calId, eventId } = parse(params.extend({ eventId: z.string().min(1).max(64) }), req.params);
    await access(id, req.user?.id ?? null, true);
    await refuseReadOnly(eventId);
    if (scopeOf(req) === "following") {
      await following(id, calId, eventId, null);
      return { ok: true };
    }
    const r = await db.query<{ link_id: string | null }>(
      `UPDATE calendar_events SET deleted_at = now(), updated_by = $4, dirty = link_id IS NOT NULL
        WHERE id = $1 AND board_id = $2 AND calendar_id = $3 AND deleted_at IS NULL RETURNING link_id`,
      [eventId, id, calId, req.user!.id],
    );
    if (!r.length) fail(404, "not_found");
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    if (r[0]!.link_id) cal.kick(r[0]!.link_id);
    return { ok: true };
  });

  // Import an .ics file (M8, D60): its events (series expanded) become board events, editable here.
  app.post("/api/boards/:id/calendars/:calId/import", async (req) => {
    const { id, calId } = parse(params, req.params);
    await access(id, req.user?.id ?? null, true);
    const file = await req.file({ limits: { fileSize: MAX_ICS_BYTES } });
    if (!file) fail(400, "no_file");
    const buf = await file!.toBuffer().catch(() => fail(413, "too_large", "読み込める .ics ファイルは 5MB までです"));
    const text = buf.toString("utf8");
    if (!/BEGIN:VCALENDAR/i.test(text)) fail(400, "bad_ics", "iCal (.ics) のファイルではありません");
    let events;
    try {
      // a year back and two ahead; recurring series become one board event per occurrence
      events = readEvents(text, new Date(Date.now() - 365 * 86400_000), new Date(Date.now() + 730 * 86400_000)).slice(0, 2000);
    } catch (e) {
      return fail(400, "bad_ics", `iCal を読めません: ${(e as Error).message}`);
    }
    const link = await primaryLink(id, calId);
    for (let i = 0; i < events.length; i += 500) {
      const part = events.slice(i, i + 500).map(clampFields);
      await db.query(
        `INSERT INTO calendar_events (id, board_id, calendar_id, title, starts_at, ends_at, all_day, note, created_by, updated_by, link_id, dirty)
         SELECT u.id, $1, $2, u.title, u.s, u.e, u.a, u.n, $3, $3, $4, $5
           FROM unnest($6::text[], $7::text[], $8::timestamptz[], $9::timestamptz[], $10::boolean[], $11::text[]) AS u(id, title, s, e, a, n)`,
        [id, calId, req.user!.id, link, !!link, part.map(() => newId()), part.map((e) => e.title), part.map((e) => e.startsAt), part.map((e) => e.endsAt), part.map((e) => e.allDay), part.map((e) => e.note)],
      );
    }
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    if (link && events.length) cal.kick(link);
    return { imported: events.length };
  });

  // Export as an .ics file (RFC 5545), e.g. to import into another calendar app.
  app.get("/api/boards/:id/calendars/:calId/export.ics", async (req, reply) => {
    const { id, calId } = parse(params, req.params);
    const a = await access(id, req.user?.id ?? null, false);
    const all = await db.query<Row>(
      `SELECT e.*, l.privacy_mode FROM calendar_events e LEFT JOIN calendar_links l ON l.id = e.link_id
        WHERE e.board_id = $1 AND e.calendar_id = $2 AND e.deleted_at IS NULL ORDER BY e.starts_at LIMIT 5000`,
      [id, calId],
    );
    const rows = req.user && atLeast(a.role, "editor") ? all : all.map(masked);
    return reply
      .header("Content-Type", "text/calendar; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="hiroba-${calId}.ics"`)
      .send(toIcs(a.board.title, rows));
  });
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsDay = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
/** Escape text per RFC 5545 §3.3.11 and fold lines at 75 octets. */
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function fold(line: string) {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) {
      out.push(cur);
      cur = " ";
    }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n");
}

export function toIcs(calendarName: string, rows: Row[]) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Hiroba//Board Calendar//JA", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${icsText(calendarName)}`];
  const stamp = icsDate(new Date());
  for (const r of rows) {
    lines.push("BEGIN:VEVENT", `UID:${r.id}@hiroba`, `DTSTAMP:${stamp}`);
    if (r.all_day) lines.push(`DTSTART;VALUE=DATE:${icsDay(r.starts_at)}`, `DTEND;VALUE=DATE:${icsDay(r.ends_at)}`);
    else lines.push(`DTSTART:${icsDate(r.starts_at)}`, `DTEND:${icsDate(r.ends_at)}`);
    lines.push(`SUMMARY:${icsText(r.title)}`);
    if (r.note) lines.push(`DESCRIPTION:${icsText(r.note)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
