/**
 * Two-way calendar sync (D6, D9, D32).
 *
 * A calendar widget can be linked to external calendars. One sync of a link:
 *  1. push: board events marked dirty (created / changed / deleted here) go out,
 *     with the etag we last saw. When the other side changed in between (412),
 *     the newer change wins (last writer wins on `updated`); what lost is kept
 *     in calendar_sync_log.
 *  2. pull: every event in the window (30 days back, a year ahead) is read;
 *     new and changed ones are copied in, ones that disappeared are removed.
 *
 * Board edits push right away (in the background); pulls run every 5 minutes
 * and on demand. Occurrences of recurring series are read-only on the board.
 * A link whose owner can no longer edit the board, or whose credentials were
 * refused, stops (status "disconnected" / "error") and the widget says so.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Db } from "../db.ts";
import { sha256 } from "../ids.ts";
import type { Secrets } from "../secrets.ts";
import type { Config } from "../config.ts";
import { atLeast, boardAccess } from "../access.ts";
import { newId } from "../ids.ts";
import { IcsUrlProvider, type IcsUrlCredentials } from "./ics-url.ts";
import { CalDavProvider, type CalDavCredentials } from "./caldav.ts";
import { GOOGLE_ENDPOINTS, GoogleProvider, type GoogleApp, type GoogleCredentials } from "./google.ts";
import { clampFields, RemoteAuthError, RemoteConflict, RemoteError, type EventFields, type Provider, type RemoteEvent } from "./types.ts";

export const WINDOW_BACK_DAYS = 30;
export const WINDOW_AHEAD_DAYS = 365;
const PULL_EVERY_MS = 5 * 60_000;
/** with push notifications working, polling is only a safety net */
const PULL_EVERY_WATCHED_MS = 30 * 60_000;
/** Google keeps a channel for at most about a week; renew a day before it ends */
const WATCH_TTL_S = 7 * 86400;
const WATCH_RENEW_MS = 86400_000;

export interface LinkRow {
  id: string;
  board_id: string;
  calendar_id: string;
  provider: "google" | "caldav" | "ics";
  account_user_id: string;
  display_name: string;
  credentials_enc: Buffer;
  remote_id: string;
  privacy_mode: "full" | "title" | "busy";
  status: "ok" | "error" | "disconnected";
  error: string | null;
  last_synced_at: Date | null;
  created_at: Date;
  [k: string]: unknown;
}

interface EventRow {
  id: string;
  title: string;
  starts_at: Date;
  ends_at: Date;
  all_day: boolean;
  note: string;
  external_id: string | null;
  external_etag: string | null;
  external_updated_at: Date | null;
  updated_at: Date;
  deleted_at: Date | null;
  dirty: boolean;
  recurring: boolean;
  [k: string]: unknown;
}

const fieldsOf = (r: EventRow): EventFields => ({ title: r.title, note: r.note, startsAt: r.starts_at, endsAt: r.ends_at, allDay: r.all_day });
const sameFields = (a: EventFields, b: EventFields) =>
  a.title === b.title && a.note === b.note && a.allDay === b.allDay && a.startsAt.getTime() === b.startsAt.getTime() && a.endsAt.getTime() === b.endsAt.getTime();

export interface SyncResult {
  pushed: number;
  pulled: number;
  removed: number;
  conflicts: number;
}

export class CalendarSync {
  private running = new Map<string, Promise<SyncResult | null>>();
  private again = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private pending = new Map<string, NodeJS.Timeout>();
  private pendingPull = new Map<string, NodeJS.Timeout>();
  readonly google: GoogleApp | null;

  constructor(
    private readonly db: Db,
    private readonly secrets: Secrets,
    private readonly config: Config,
    /** tell open boards that a calendar changed */
    private readonly changed: (boardId: string, calendarId: string) => void,
  ) {
    this.google = config.google ? { ...config.google, endpoints: config.googleEndpoints ?? GOOGLE_ENDPOINTS } : null;
  }

  start() {
    const every = this.config.calendarPollMs ?? 60_000;
    if (every > 0) this.timer = setInterval(() => void this.pollDue(), every);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    for (const t of [...this.pending.values(), ...this.pendingPull.values()]) clearTimeout(t);
    this.pending.clear();
    this.pendingPull.clear();
    await Promise.allSettled([...this.running.values()]);
  }

  // ---- credentials ----

  seal(creds: GoogleCredentials | CalDavCredentials | IcsUrlCredentials): Buffer {
    return this.secrets.encrypt(JSON.stringify(creds));
  }

  provider(link: Pick<LinkRow, "id" | "provider" | "credentials_enc">): Provider & { calendars(): ReturnType<Provider["calendars"]> } {
    const creds = JSON.parse(this.secrets.decrypt(link.credentials_enc));
    if (link.provider === "google") {
      if (!this.google) throw new RemoteAuthError("このサーバーでは Google カレンダー連携が無効になっています");
      return new GoogleProvider(this.google, creds as GoogleCredentials, async (c) => {
        await this.db.query("UPDATE calendar_links SET credentials_enc = $2 WHERE id = $1", [link.id, this.seal(c)]);
      });
    }
    if (link.provider === "ics") return new IcsUrlProvider(creds as IcsUrlCredentials, this.config.allowPrivateFetch === true);
    return new CalDavProvider(creds as CalDavCredentials, this.config.allowPrivateFetch === true);
  }

  // ---- scheduling ----

  /** Run a sync of one link now (or right after the one in progress). */
  run(linkId: string, opts: { pull?: boolean } = {}): Promise<SyncResult | null> {
    const cur = this.running.get(linkId);
    if (cur) {
      // one queued follow-up is enough: it will see every change made meanwhile
      if (!this.again.has(linkId)) {
        this.again.add(linkId);
        const next = cur.then(() => {
          this.again.delete(linkId);
          return this.run(linkId, opts);
        });
        return next;
      }
      return cur;
    }
    const p = this.syncLink(linkId, opts.pull !== false).finally(() => this.running.delete(linkId));
    this.running.set(linkId, p);
    return p;
  }

  /** Board-side change: push it in the background, shortly (a burst of edits goes out as one round). */
  kick(linkId: string) {
    const delay = this.config.calendarPushDelayMs ?? 1500;
    if (delay < 0 || this.pending.has(linkId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(linkId);
      void this.run(linkId, { pull: false }).catch(() => {});
    }, delay);
    timer.unref();
    this.pending.set(linkId, timer);
  }

  private async pollDue() {
    const due = await this.db
      .query<{ id: string }>(
        `SELECT id FROM calendar_links WHERE status <> 'disconnected'
           AND (last_synced_at IS NULL OR last_synced_at < now() - make_interval(secs => CASE WHEN watch_expires_at > now() OR provider = 'ics' THEN $2 ELSE $1 END)
                OR (watch_expires_at IS NOT NULL AND watch_expires_at < now() + make_interval(secs => $3)))
         ORDER BY last_synced_at NULLS FIRST LIMIT 20`,
        [PULL_EVERY_MS / 1000, PULL_EVERY_WATCHED_MS / 1000, WATCH_RENEW_MS / 1000],
      )
      .catch(() => []);
    for (const { id } of due) await this.run(id).catch(() => {});
  }

  // ---- one sync ----

  private async syncLink(linkId: string, pull: boolean): Promise<SyncResult | null> {
    const link = await this.db.one<LinkRow>("SELECT * FROM calendar_links WHERE id = $1", [linkId]);
    if (!link || link.status === "disconnected") return null;
    const result: SyncResult = { pushed: 0, pulled: 0, removed: 0, conflicts: 0 };

    // the person who connected it must still be able to edit this board
    const owner = await this.db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [link.account_user_id]);
    const access = await boardAccess(this.db, link.board_id, link.account_user_id);
    if (!owner || owner.disabled_at || !access || !atLeast(access.role, "editor")) {
      await this.setStatus(link.id, "disconnected", "接続した人がこのボードを編集できなくなったため、同期を止めました");
      this.changed(link.board_id, link.calendar_id);
      return null;
    }

    try {
      const p = this.provider(link);
      await this.push(link, p, result);
      if (pull) await this.pull(link, p, result);
      if (pull && p instanceof GoogleProvider) await this.ensureWatch(link, p).catch(() => {}); // polling still covers us
      await this.db.query("UPDATE calendar_links SET status = 'ok', error = NULL" + (pull ? ", last_synced_at = now()" : "") + " WHERE id = $1", [link.id]);
    } catch (e) {
      const auth = e instanceof RemoteAuthError;
      await this.setStatus(link.id, "error", (e as Error).message.slice(0, 500), pull);
      if (link.status !== "error") this.changed(link.board_id, link.calendar_id);
      if (!auth) throw e;
      return null;
    }
    if (result.pushed || result.pulled || result.removed || result.conflicts || link.status !== "ok") this.changed(link.board_id, link.calendar_id);
    return result;
  }

  /**
   * "This and all following" for one occurrence of an external series (changed, or deleted
   * when `replacement` is null): done on the provider at once, then read back.
   */
  async splitSeries(eventId: string, replacement: EventFields | null) {
    const row = await this.db.one<EventRow & { link_id: string | null }>("SELECT * FROM calendar_events WHERE id = $1 AND deleted_at IS NULL", [eventId]);
    if (!row?.link_id || !row.recurring || !row.external_id) throw new RemoteError("繰り返しの予定ではありません");
    const link = await this.db.one<LinkRow>("SELECT * FROM calendar_links WHERE id = $1", [row.link_id]);
    if (!link || link.status === "disconnected") throw new RemoteError("外部カレンダーとの連携が止まっています");
    // push anything pending first, so the series we split is the current one
    await this.run(link.id, { pull: false });
    await this.provider(link).splitSeries(link.remote_id, row.external_id, replacement ? clampFields(replacement) : null);
    await this.run(link.id);
  }

  // ---- Google push notifications ----

  private get webhookAddress() {
    const on = this.config.googleWebhooks ?? this.config.publicUrl.startsWith("https://");
    return on ? `${this.config.publicUrl}/api/calendar/google/notify` : null;
  }

  /** Make sure Google will tell us about changes to this link's calendar, renewing the channel before it ends. */
  private async ensureWatch(link: LinkRow, p: GoogleProvider) {
    const address = this.webhookAddress;
    if (!address) return;
    const expires = link.watch_expires_at as Date | null;
    if (link.watch_channel_id && expires && expires.getTime() - Date.now() > WATCH_RENEW_MS) return;
    const channelId = randomUUID();
    const token = randomBytes(24).toString("base64url");
    const w = await p.watch(link.remote_id, channelId, address, token, WATCH_TTL_S);
    const old = { id: link.watch_channel_id as string | null, resource: link.watch_resource_id as string | null };
    await this.db.query(
      "UPDATE calendar_links SET watch_channel_id = $2, watch_resource_id = $3, watch_token_hash = $4, watch_expires_at = $5 WHERE id = $1",
      [link.id, channelId, w.resourceId, sha256(token), w.expiresAt],
    );
    if (old.id && old.resource) await p.stopChannel(old.id, old.resource).catch(() => {});
  }

  /**
   * A notification from Google. Returns false when it is not for a channel of ours
   * (or the token does not match): nothing happens then.
   */
  async notified(channelId: string, token: string, state: string): Promise<boolean> {
    const link = await this.db.one<LinkRow>("SELECT * FROM calendar_links WHERE watch_channel_id = $1", [channelId]);
    if (!link || !link.watch_token_hash) return false;
    const a = Buffer.from(sha256(token));
    const b = Buffer.from(link.watch_token_hash as string);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    if (state === "sync") return true; // "channel created": nothing changed yet
    // a burst of notifications becomes one pull
    if (!this.pendingPull.has(link.id)) {
      const t = setTimeout(() => {
        this.pendingPull.delete(link.id);
        void this.run(link.id).catch(() => {});
      }, this.config.calendarPushDelayMs !== undefined && this.config.calendarPushDelayMs < 0 ? 0 : 1000);
      t.unref();
      this.pendingPull.set(link.id, t);
    }
    return true;
  }

  /** Stop Google's notifications for a link that goes away. */
  async unwatch(link: LinkRow) {
    if (link.provider !== "google" || !link.watch_channel_id || !link.watch_resource_id) return;
    const p = this.provider(link);
    if (p instanceof GoogleProvider) await p.stopChannel(link.watch_channel_id as string, link.watch_resource_id as string).catch(() => {});
  }

  private async setStatus(id: string, status: LinkRow["status"], error: string | null, touched = true) {
    await this.db.query(`UPDATE calendar_links SET status = $2, error = $3${touched ? ", last_synced_at = now()" : ""} WHERE id = $1`, [id, status, error]);
  }

  private log(link: LinkRow, eventId: string | null, action: string, detail: object) {
    return this.db.query("INSERT INTO calendar_sync_log (link_id, event_id, action, detail) VALUES ($1, $2, $3, $4)", [link.id, eventId, action, JSON.stringify(detail)]);
  }

  /** Copy a remote event over a local row. */
  private async applyRemote(eventId: string, r: RemoteEvent) {
    await this.db.query(
      `UPDATE calendar_events SET title = $2, note = $3, starts_at = $4, ends_at = $5, all_day = $6, recurring = $7,
              external_id = $8, external_etag = $9, external_updated_at = $10, dirty = false, deleted_at = NULL, updated_at = now()
        WHERE id = $1`,
      [eventId, r.title, r.note, r.startsAt, r.endsAt, r.allDay, r.recurring, r.id, r.etag, r.updated],
    );
  }

  private async push(link: LinkRow, p: Provider, result: SyncResult) {
    const rows = await this.db.query<EventRow>("SELECT * FROM calendar_events WHERE link_id = $1 AND dirty ORDER BY updated_at LIMIT 500", [link.id]);
    for (const row of rows) {
      // newer local change than what we last saw remotely?
      const localNewer = (r: RemoteEvent) => !r.updated || (row.deleted_at ?? row.updated_at) >= r.updated;
      if (row.deleted_at) {
        if (row.external_id) {
          try {
            await p.remove(link.remote_id, row.external_id, row.external_etag);
          } catch (e) {
            if (!(e instanceof RemoteConflict)) throw e;
            const r = await p.get(link.remote_id, row.external_id);
            if (r && !localNewer(r)) {
              // edited over there after we deleted it here: keep their version
              await this.applyRemote(row.id, r);
              await this.log(link, row.id, "kept-remote-over-local-delete", { title: r.title });
              result.conflicts++;
              continue;
            }
            if (r) await p.remove(link.remote_id, row.external_id, null);
          }
        }
        await this.db.query("UPDATE calendar_events SET dirty = false WHERE id = $1", [row.id]);
        result.pushed++;
        continue;
      }
      if (!row.external_id) {
        const made = await p.create(link.remote_id, `${row.id}@hiroba`, fieldsOf(row));
        await this.db.query("UPDATE calendar_events SET external_id = $2, external_etag = $3, external_updated_at = $4, dirty = false WHERE id = $1", [
          row.id,
          made.id,
          made.etag,
          made.updated,
        ]);
        result.pushed++;
        continue;
      }
      try {
        const u = await p.update(link.remote_id, row.external_id, row.external_etag, fieldsOf(row));
        await this.db.query("UPDATE calendar_events SET external_etag = $2, external_updated_at = $3, dirty = false WHERE id = $1", [row.id, u.etag, u.updated]);
        result.pushed++;
      } catch (e) {
        if (!(e instanceof RemoteConflict)) throw e;
        result.conflicts++;
        const r = await p.get(link.remote_id, row.external_id);
        if (!r) {
          // deleted over there while edited here: the deletion stands (it has no time to compare), the edit is logged
          await this.db.query("UPDATE calendar_events SET deleted_at = now(), dirty = false WHERE id = $1", [row.id]);
          await this.log(link, row.id, "remote-delete-over-local-edit", { title: row.title, startsAt: row.starts_at, endsAt: row.ends_at, note: row.note });
        } else if (localNewer(r)) {
          const u = await p.update(link.remote_id, row.external_id, null, fieldsOf(row));
          await this.db.query("UPDATE calendar_events SET external_etag = $2, external_updated_at = $3, dirty = false WHERE id = $1", [row.id, u.etag, u.updated]);
          await this.log(link, row.id, "local-over-remote", { overwritten: { title: r.title, startsAt: r.startsAt, endsAt: r.endsAt, note: r.note } });
        } else {
          await this.applyRemote(row.id, r);
          await this.log(link, row.id, "remote-over-local", { overwritten: { title: row.title, startsAt: row.starts_at, endsAt: row.ends_at, note: row.note } });
        }
      }
    }
  }

  private async pull(link: LinkRow, p: Provider, result: SyncResult) {
    const from = new Date(Date.now() - WINDOW_BACK_DAYS * 86400_000);
    const to = new Date(Date.now() + WINDOW_AHEAD_DAYS * 86400_000);
    const remote = await p.list(link.remote_id, from, to);
    const byId = new Map(remote.map((r) => [r.id, r]));
    const local = await this.db.query<EventRow>(
      `SELECT * FROM calendar_events WHERE link_id = $1 AND external_id IS NOT NULL AND deleted_at IS NULL AND starts_at < $3 AND ends_at > $2`,
      [link.id, from, to],
    );
    const seen = new Set<string>();
    for (const row of local) {
      const r = byId.get(row.external_id!);
      seen.add(row.external_id!);
      if (!r) {
        if (row.dirty) continue; // changed here since the push above: next round
        await this.db.query("UPDATE calendar_events SET deleted_at = now(), dirty = false WHERE id = $1", [row.id]);
        result.removed++;
        continue;
      }
      if (row.dirty || (r.etag === row.external_etag && sameFields(r, fieldsOf(row)) && r.recurring === row.recurring)) continue;
      await this.applyRemote(row.id, r);
      result.pulled++;
    }
    const fresh = remote.filter((r) => !seen.has(r.id));
    if (fresh.length) {
      // a row may exist outside the window (or deleted): reuse it instead of duplicating
      const known = await this.db.query<{ id: string; external_id: string }>("SELECT id, external_id FROM calendar_events WHERE link_id = $1 AND external_id = ANY($2)", [
        link.id,
        fresh.map((r) => r.id),
      ]);
      const existing = new Map(known.map((k) => [k.external_id, k.id]));
      for (const r of fresh) {
        const id = existing.get(r.id);
        if (id) await this.applyRemote(id, r);
        else
          await this.db.query(
            `INSERT INTO calendar_events (id, board_id, calendar_id, title, starts_at, ends_at, all_day, note, created_by, updated_by,
                                          link_id, external_id, external_etag, external_updated_at, recurring)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, $14)`,
            [newId(), link.board_id, link.calendar_id, r.title, r.startsAt, r.endsAt, r.allDay, r.note, link.account_user_id, link.id, r.id, r.etag, r.updated, r.recurring],
          );
        result.pulled++;
      }
    }
  }
}
