/**
 * Board calendars: one per calendar widget (calendar id = widget id).
 * View: anyone who can view the board. Edit: editors and the owner.
 * Changes are pushed as a "calendar changed" hint; clients refetch their range.
 * External sync (Google / iCloud) arrives in M3.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess } from "../access.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";

const params = z.object({ id: z.string().min(1).max(64), calId: z.string().regex(/^[\w-]{1,64}$/) });
const eventBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    allDay: z.boolean().default(false),
    note: z.string().max(2000).default(""),
  })
  .refine((e) => new Date(e.endsAt) >= new Date(e.startsAt), "終了は開始より後にしてください");

interface Row {
  id: string;
  title: string;
  starts_at: Date;
  ends_at: Date;
  all_day: boolean;
  note: string;
  [k: string]: unknown;
}
const toJson = (r: Row) => ({ id: r.id, title: r.title, startsAt: r.starts_at, endsAt: r.ends_at, allDay: r.all_day, note: r.note });

export function calendarRoutes(app: FastifyInstance, db: Db, sync: Sync) {
  async function access(boardId: string, userId: string | null, edit: boolean) {
    const a = await boardAccess(db, boardId, userId);
    if (!a) fail(404, "not_found");
    if (edit && (!userId || !atLeast(a!.role, "editor"))) fail(403, "forbidden", "予定を編集する権限がありません");
    return a!;
  }

  app.get("/api/boards/:id/calendars/:calId/events", async (req) => {
    const { id, calId } = parse(params, req.params);
    const q = parse(z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) }), req.query);
    await access(id, req.user?.id ?? null, false);
    const rows = await db.query<Row>(
      `SELECT * FROM calendar_events WHERE board_id = $1 AND calendar_id = $2 AND deleted_at IS NULL
          AND starts_at < $4 AND ends_at > $3 ORDER BY starts_at LIMIT 500`,
      [id, calId, q.from, q.to],
    );
    return { events: rows.map(toJson) };
  });

  app.post("/api/boards/:id/calendars/:calId/events", async (req) => {
    const { id, calId } = parse(params, req.params);
    const e = parse(eventBody, req.body);
    await access(id, req.user?.id ?? null, true);
    const [row] = await db.query<Row>(
      `INSERT INTO calendar_events (id, board_id, calendar_id, title, starts_at, ends_at, all_day, note, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING *`,
      [newId(), id, calId, e.title, e.startsAt, e.endsAt, e.allDay, e.note, req.user!.id],
    );
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    return { event: toJson(row!) };
  });

  app.put("/api/boards/:id/calendars/:calId/events/:eventId", async (req) => {
    const { id, calId, eventId } = parse(params.extend({ eventId: z.string().min(1).max(64) }), req.params);
    const e = parse(eventBody, req.body);
    await access(id, req.user?.id ?? null, true);
    const [row] = await db.query<Row>(
      `UPDATE calendar_events SET title = $4, starts_at = $5, ends_at = $6, all_day = $7, note = $8, updated_by = $9, updated_at = now()
        WHERE id = $1 AND board_id = $2 AND calendar_id = $3 AND deleted_at IS NULL RETURNING *`,
      [eventId, id, calId, e.title, e.startsAt, e.endsAt, e.allDay, e.note, req.user!.id],
    );
    if (!row) fail(404, "not_found");
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    return { event: toJson(row!) };
  });

  app.delete("/api/boards/:id/calendars/:calId/events/:eventId", async (req) => {
    const { id, calId, eventId } = parse(params.extend({ eventId: z.string().min(1).max(64) }), req.params);
    await access(id, req.user?.id ?? null, true);
    const r = await db.query(
      "UPDATE calendar_events SET deleted_at = now(), updated_by = $4 WHERE id = $1 AND board_id = $2 AND calendar_id = $3 AND deleted_at IS NULL RETURNING id",
      [eventId, id, calId, req.user!.id],
    );
    if (!r.length) fail(404, "not_found");
    sync.broadcast(id, { type: "calendar", calendarId: calId });
    return { ok: true };
  });

  // Export as an .ics file (RFC 5545), e.g. to import into another calendar app.
  app.get("/api/boards/:id/calendars/:calId/export.ics", async (req, reply) => {
    const { id, calId } = parse(params, req.params);
    const a = await access(id, req.user?.id ?? null, false);
    const rows = await db.query<Row>(
      "SELECT * FROM calendar_events WHERE board_id = $1 AND calendar_id = $2 AND deleted_at IS NULL ORDER BY starts_at LIMIT 5000",
      [id, calId],
    );
    return reply
      .header("Content-Type", "text/calendar; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="hiroba-${calId}.ics"`)
      .send(toIcs(a.board.title, rows));
  });
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsDay = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
/** Escape text per RFC 5545 §3.3.11 and fold lines at 75 octets. */
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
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
