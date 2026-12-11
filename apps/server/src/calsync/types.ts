/** What the sync engine needs from an external calendar (Google, CalDAV). */
import type { EventFields } from "./ics.ts";

export type { EventFields };

export interface RemoteEvent extends EventFields {
  /** Google event id, or CalDAV href (+ "#" + recurrence id for one occurrence of a series) */
  id: string;
  etag: string;
  updated: Date | null;
  /** an occurrence of a recurring series: read-only on the board */
  recurring: boolean;
}

export interface RemoteCalendar {
  id: string;
  name: string;
  readOnly: boolean;
}

export interface Provider {
  calendars(): Promise<RemoteCalendar[]>;
  /** Events touching [from, to), recurring series expanded. */
  list(calendarId: string, from: Date, to: Date): Promise<RemoteEvent[]>;
  /** One event, or null when it no longer exists. */
  get(calendarId: string, id: string): Promise<RemoteEvent | null>;
  create(calendarId: string, uid: string, e: EventFields): Promise<{ id: string; etag: string; updated: Date | null }>;
  /** etag null: overwrite whatever is there. Throws RemoteConflict when the etag no longer matches. */
  update(calendarId: string, id: string, etag: string | null, e: EventFields): Promise<{ etag: string; updated: Date | null }>;
  remove(calendarId: string, id: string, etag: string | null): Promise<void>;
  /**
   * "This and all following": the series of occurrence `id` ends just before it; with
   * `replacement`, a new series starts there with those fields. Throws when `id` is the
   * first occurrence (that is the whole series).
   */
  splitSeries(calendarId: string, id: string, replacement: EventFields | null): Promise<void>;
}

/** The remote copy changed since we last saw it (HTTP 412). */
export class RemoteConflict extends Error {}
/** Credentials were refused: the link needs to be connected again. */
export class RemoteAuthError extends Error {}
/** Anything else that went wrong talking to the provider. */
export class RemoteError extends Error {}

/** Titles and notes from outside must fit the board's limits. */
export const clampFields = (e: EventFields): EventFields => ({
  title: e.title.replace(/\s+/g, " ").trim().slice(0, 200) || "(無題)",
  note: e.note.slice(0, 2000),
  startsAt: e.startsAt,
  endsAt: e.endsAt < e.startsAt ? e.startsAt : e.endsAt,
  allDay: e.allDay,
});
