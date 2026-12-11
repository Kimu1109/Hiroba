/**
 * Google Calendar API v3 with OAuth 2.0 (offline access, refresh tokens).
 * Scopes: calendar.calendarlist.readonly (pick a calendar) + calendar.events
 * (read and write events), the smallest pair that does the job.
 */
import { splitRule } from "./ics.ts";
import { clampFields, RemoteAuthError, RemoteConflict, RemoteError, type EventFields, type Provider, type RemoteCalendar, type RemoteEvent } from "./types.ts";

export const GOOGLE_SCOPES = "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events";

export interface GoogleEndpoints {
  auth: string;
  token: string;
  api: string;
}
export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  api: "https://www.googleapis.com/calendar/v3",
};

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
  endpoints: GoogleEndpoints;
}

export interface GoogleCredentials {
  refreshToken: string;
  accessToken?: string;
  /** ms since epoch */
  expiresAt?: number;
}

/** Exchange an authorization code (from the consent screen) for tokens. */
export async function googleExchangeCode(app: GoogleApp, code: string, redirectUri: string, codeVerifier: string): Promise<GoogleCredentials> {
  const r = await fetch(app.endpoints.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: app.clientId, client_secret: app.clientSecret, code_verifier: codeVerifier }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!r.ok || !j.access_token) throw new RemoteError(`token exchange failed: ${j.error ?? r.status}`);
  if (!j.refresh_token) throw new RemoteError("no refresh token (offline access was not granted)");
  return { refreshToken: j.refresh_token, accessToken: j.access_token, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000 };
}

interface GEvent {
  id: string;
  etag: string;
  status?: string;
  summary?: string;
  description?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  updated?: string;
  recurringEventId?: string;
  recurrence?: string[];
}

const fromGoogle = (e: GEvent): RemoteEvent => {
  const allDay = !!e.start?.date;
  const startsAt = new Date(allDay ? `${e.start!.date}T00:00:00Z` : e.start?.dateTime ?? 0);
  const endsAt = new Date(e.end?.date ? `${e.end.date}T00:00:00Z` : e.end?.dateTime ?? startsAt);
  return {
    id: e.id,
    etag: e.etag,
    ...clampFields({ title: e.summary ?? "", note: e.description ?? "", startsAt, endsAt, allDay }),
    updated: e.updated ? new Date(e.updated) : null,
    recurring: !!e.recurringEventId || !!e.recurrence,
  };
};

const day = (d: Date) => d.toISOString().slice(0, 10);
const toGoogle = (e: EventFields) => ({
  summary: e.title,
  description: e.note,
  start: e.allDay ? { date: day(e.startsAt), dateTime: null } : { dateTime: e.startsAt.toISOString(), date: null },
  end: e.allDay ? { date: day(e.endsAt), dateTime: null } : { dateTime: e.endsAt.toISOString(), date: null },
});

export class GoogleProvider implements Provider {
  constructor(
    private readonly app: GoogleApp,
    private creds: GoogleCredentials,
    /** called when the access token was refreshed, to store the new one */
    private readonly onCredentials: (c: GoogleCredentials) => Promise<void>,
  ) {}

  private async token(force = false): Promise<string> {
    if (!force && this.creds.accessToken && (this.creds.expiresAt ?? 0) > Date.now() + 60_000) return this.creds.accessToken;
    const r = await fetch(this.app.endpoints.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.creds.refreshToken, client_id: this.app.clientId, client_secret: this.app.clientSecret }),
      signal: AbortSignal.timeout(15_000),
    }).catch((e) => {
      throw new RemoteError(`token refresh: ${(e as Error).message}`);
    });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (j.error === "invalid_grant" || r.status === 401) throw new RemoteAuthError("Google の認可が取り消されたか期限切れです");
    if (!r.ok || !j.access_token) throw new RemoteError(`token refresh failed: ${j.error ?? r.status}`);
    this.creds = { ...this.creds, accessToken: j.access_token, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000 };
    await this.onCredentials(this.creds);
    return j.access_token;
  }

  private async call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await fetch(`${this.app.endpoints.api}${path}`, {
        method,
        headers: { authorization: `Bearer ${await this.token(attempt > 0)}`, ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      }).catch((e) => {
        throw new RemoteError((e as Error).message);
      });
      if (r.status === 401 && attempt === 0) continue; // token went stale: refresh once
      const json = (r.status === 204 ? {} : await r.json().catch(() => ({}))) as T;
      if (r.status === 401 || r.status === 403) throw new RemoteAuthError("Google が操作を拒否しました (権限がありません)");
      if (r.status === 412) throw new RemoteConflict("changed on Google");
      return { status: r.status, json };
    }
    throw new RemoteAuthError("Google の認可が無効です");
  }

  private ok<T>(r: { status: number; json: T }, what: string) {
    if (r.status < 200 || r.status >= 300) throw new RemoteError(`${what}: HTTP ${r.status}`);
    return r.json;
  }

  /** Ask Google to POST to `address` when events change (push notifications). */
  async watch(calendarId: string, channelId: string, address: string, token: string, ttlSeconds: number) {
    const j = this.ok(
      await this.call<{ resourceId: string; expiration?: string }>("POST", `/calendars/${encodeURIComponent(calendarId)}/events/watch`, {
        id: channelId,
        type: "web_hook",
        address,
        token,
        params: { ttl: String(ttlSeconds) },
      }),
      "watch",
    );
    return { resourceId: j.resourceId, expiresAt: new Date(j.expiration ? Number(j.expiration) : Date.now() + ttlSeconds * 1000) };
  }

  async stopChannel(channelId: string, resourceId: string) {
    const r = await this.call("POST", "/channels/stop", { id: channelId, resourceId });
    if (r.status !== 404) this.ok(r, "stop channel");
  }

  async calendars(): Promise<RemoteCalendar[]> {
    const j = this.ok(await this.call<{ items?: { id: string; summary: string; summaryOverride?: string; accessRole: string; primary?: boolean }[] }>("GET", "/users/me/calendarList?minAccessRole=reader"), "calendar list");
    return (j.items ?? []).map((c) => ({ id: c.primary ? "primary" : c.id, name: c.summaryOverride ?? c.summary, readOnly: c.accessRole === "reader" || c.accessRole === "freeBusyReader" }));
  }

  async name(calendarId: string): Promise<string> {
    const j = this.ok(await this.call<{ summary?: string }>("GET", `/calendars/${encodeURIComponent(calendarId)}`), "calendar");
    return j.summary ?? calendarId;
  }

  async list(calendarId: string, from: Date, to: Date): Promise<RemoteEvent[]> {
    const out: RemoteEvent[] = [];
    let pageToken = "";
    for (let page = 0; page < 40; page++) {
      const q = new URLSearchParams({ singleEvents: "true", timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: "2500", ...(pageToken ? { pageToken } : {}) });
      const j = this.ok(await this.call<{ items?: GEvent[]; nextPageToken?: string }>("GET", `/calendars/${encodeURIComponent(calendarId)}/events?${q}`), "list events");
      for (const e of j.items ?? []) if (e.status !== "cancelled") out.push(fromGoogle(e));
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    return out;
  }

  async get(calendarId: string, id: string): Promise<RemoteEvent | null> {
    const r = await this.call<GEvent>("GET", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`);
    if (r.status === 404 || r.status === 410) return null;
    const e = this.ok(r, "get event");
    return e.status === "cancelled" ? null : fromGoogle(e);
  }

  async create(calendarId: string, _uid: string, e: EventFields) {
    const j = this.ok(await this.call<GEvent>("POST", `/calendars/${encodeURIComponent(calendarId)}/events`, toGoogle(e)), "create event");
    return { id: j.id, etag: j.etag, updated: j.updated ? new Date(j.updated) : null };
  }

  async update(calendarId: string, id: string, etag: string | null, e: EventFields) {
    const r = await this.call<GEvent>("PATCH", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, toGoogle(e), etag ? { "if-match": etag } : {});
    if (r.status === 404 || r.status === 410) throw new RemoteConflict("deleted on Google");
    const j = this.ok(r, "update event");
    return { etag: j.etag, updated: j.updated ? new Date(j.updated) : null };
  }

  async splitSeries(calendarId: string, id: string, replacement: EventFields | null) {
    const cal = encodeURIComponent(calendarId);
    const inst = this.ok(await this.call<GEvent & { originalStartTime?: { date?: string; dateTime?: string } }>("GET", `/calendars/${cal}/events/${encodeURIComponent(id)}`), "get occurrence");
    if (!inst.recurringEventId || !inst.originalStartTime) throw new RemoteError("繰り返しの予定ではありません");
    const masterId = inst.recurringEventId;
    const master = this.ok(
      await this.call<GEvent & { start: { date?: string; dateTime?: string; timeZone?: string }; recurrence?: string[] }>("GET", `/calendars/${cal}/events/${encodeURIComponent(masterId)}`),
      "get series",
    );
    const allDay = !!inst.originalStartTime.date;
    const splitAt = new Date(allDay ? `${inst.originalStartTime.date}T00:00:00Z` : inst.originalStartTime.dateTime!);
    // occurrences the rule produced before the split (cancelled ones too: COUNT counts them)
    const q = new URLSearchParams({ timeMax: splitAt.toISOString(), showDeleted: "true", maxResults: "2500" });
    const before = (this.ok(await this.call<{ items?: unknown[] }>("GET", `/calendars/${cal}/events/${encodeURIComponent(masterId)}/instances?${q}`), "list occurrences").items ?? []).length;
    if (before === 0) throw new RemoteError("最初の回からの変更は、元のカレンダーでシリーズ全体を変更してください");
    const lines = master.recurrence ?? [];
    const rule = lines.find((l) => l.startsWith("RRULE:"));
    if (!rule) throw new RemoteError("繰り返しの規則が読めません");
    const { head, tail } = splitRule(rule.slice("RRULE:".length), before, splitAt, allDay);
    const r = await this.call("PATCH", `/calendars/${cal}/events/${encodeURIComponent(masterId)}`, { recurrence: lines.map((l) => (l === rule ? `RRULE:${head}` : l)) }, { "if-match": master.etag });
    if (r.status === 404 || r.status === 410) throw new RemoteConflict("deleted on Google");
    this.ok(r, "shorten series");
    if (replacement && tail) {
      // recurring events need a time zone: the series' own, so it repeats at the same local time
      const tz = master.start.timeZone ?? "UTC";
      const body = toGoogle(replacement) as { start: Record<string, unknown>; end: Record<string, unknown> } & Record<string, unknown>;
      if (!replacement.allDay) {
        body.start.timeZone = tz;
        body.end.timeZone = tz;
      }
      this.ok(await this.call("POST", `/calendars/${cal}/events`, { ...body, recurrence: [`RRULE:${tail}`] }), "new series");
    }
  }

  async remove(calendarId: string, id: string, etag: string | null) {
    const r = await this.call("DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, undefined, etag ? { "if-match": etag } : {});
    if (r.status === 404 || r.status === 410) return;
    this.ok(r, "delete event");
  }
}
