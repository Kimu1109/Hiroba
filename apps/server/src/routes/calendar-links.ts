/**
 * Connecting a calendar widget to external calendars (D6, D9, D32).
 *
 * Only editors (and the owner) of the board see and manage links; each link
 * acts with the account of the person who connected it. Google uses OAuth
 * (offline access); iCloud and other CalDAV servers use a user name and an
 * (app-specific) password. Credentials are stored encrypted (secrets.ts) and
 * never sent back to the browser.
 */
import type { FastifyInstance } from "fastify";
import * as client from "openid-client";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Sync } from "../sync.ts";
import type { Db } from "../db.ts";
import { atLeast, boardAccess } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse, requireUser } from "../http.ts";
import { newId } from "../ids.ts";
import { CalDavProvider, ICLOUD_URL } from "../calsync/caldav.ts";
import { fetchIcs, icsHttpUrl, icsName } from "../calsync/ics-url.ts";
import { HUE_IDS } from "@hiroba/shared";
import { GOOGLE_SCOPES, googleExchangeCode, GoogleProvider } from "../calsync/google.ts";
import type { CalendarSync, LinkRow } from "../calsync/engine.ts";
import { RemoteAuthError, RemoteError } from "../calsync/types.ts";
import { safeNext } from "./oidc.ts";

const params = z.object({ id: z.string().min(1).max(64), calId: z.string().regex(/^[\w-]{1,64}$/) });
const linkParams = params.extend({ linkId: z.string().min(1).max(64) });
const privacy = z.enum(["full", "title", "busy"]);
const davBody = z.object({
  url: z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), "http(s) の URL").optional(),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
});

const linkJson = (l: LinkRow, me: string) => ({
  id: l.id,
  provider: l.provider,
  name: l.display_name,
  privacyMode: l.privacy_mode,
  status: l.status,
  error: l.error,
  lastSyncedAt: l.last_synced_at,
  /** the person who connected it (only they can switch calendars) */
  mine: l.account_user_id === me,
  accountName: (l.account_name as string | undefined) ?? null,
  /** one of the 8 colours (M8): its events show in it */
  color: (l.color as string | null) ?? null,
});

const remoteMessage = (e: unknown) =>
  e instanceof RemoteAuthError || e instanceof RemoteError ? (e as Error).message : "外部カレンダーとの通信に失敗しました";

export function calendarLinkRoutes(app: FastifyInstance, db: Db, cal: CalendarSync, config: Config, sync: Sync) {
  const davTries = new RateLimiter(20, 15 * 60_000);
  const googleRedirect = `${config.publicUrl}/api/calendar/google/callback`;

  async function editor(boardId: string, userId: string) {
    const a = await boardAccess(db, boardId, userId);
    if (!a) fail(404, "not_found");
    if (!atLeast(a!.role, "editor")) fail(403, "forbidden", "外部カレンダーの連携は編集者とオーナーだけが設定できます");
    return a!;
  }
  async function link(boardId: string, calId: string, linkId: string) {
    const l = await db.one<LinkRow>("SELECT * FROM calendar_links WHERE id = $1 AND board_id = $2 AND calendar_id = $3", [linkId, boardId, calId]);
    if (!l) fail(404, "not_found");
    return l!;
  }
  async function create(boardId: string, calId: string, userId: string, provider: "google" | "caldav" | "ics", name: string, creds: Buffer, remoteId: string) {
    const id = newId();
    await db.query(
      `INSERT INTO calendar_links (id, board_id, calendar_id, provider, account_user_id, display_name, credentials_enc, remote_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, boardId, calId, provider, userId, name.slice(0, 200), creds, remoteId],
    );
    // first sync in the background: the dialog shows it as "同期中"
    void cal.run(id).catch(() => {});
    return id;
  }

  app.get("/api/boards/:id/calendars/:calId/links", async (req) => {
    const user = requireUser(req);
    const { id, calId } = parse(params, req.params);
    await editor(id, user.id);
    const rows = await db.query<LinkRow>(
      `SELECT l.*, u.display_name AS account_name FROM calendar_links l JOIN users u ON u.id = l.account_user_id
        WHERE l.board_id = $1 AND l.calendar_id = $2 ORDER BY l.created_at`,
      [id, calId],
    );
    return { links: rows.map((l) => linkJson(l, user.id)), google: !!cal.google };
  });

  // ---- Google ----

  app.post("/api/boards/:id/calendars/:calId/links/google", async (req) => {
    const user = requireUser(req);
    const { id, calId } = parse(params, req.params);
    await editor(id, user.id);
    if (!cal.google) fail(400, "not_configured", "このサーバーでは Google カレンダー連携が設定されていません (管理者が GOOGLE_CLIENT_ID を設定します)");
    const { next } = parse(z.object({ next: z.string().max(500).optional() }), req.body ?? {});
    const state = client.randomState();
    const verifier = client.randomPKCECodeVerifier();
    await db.query("DELETE FROM oauth_states WHERE expires_at < now()");
    await db.query(`INSERT INTO oauth_states (state, kind, data, code_verifier, expires_at) VALUES ($1, 'gcal', $2, $3, now() + interval '15 minutes')`, [
      state,
      JSON.stringify({ boardId: id, calId, userId: user.id, next: safeNext(next ?? `/b/${id}`) }),
      verifier,
    ]);
    const url = new URL(cal.google!.endpoints.auth);
    url.search = new URLSearchParams({
      client_id: cal.google!.clientId,
      redirect_uri: googleRedirect,
      response_type: "code",
      scope: GOOGLE_SCOPES,
      access_type: "offline",
      prompt: "consent", // always hand out a refresh token
      include_granted_scopes: "true",
      state,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    }).toString();
    return { url: url.href };
  });

  app.get("/api/calendar/google/callback", async (req, reply) => {
    const q = req.query as { state?: unknown; code?: unknown; error?: unknown };
    const user = req.user;
    const state = typeof q.state === "string" ? q.state : "";
    const [row] = state
      ? await db.query<{ data: { boardId: string; calId: string; userId: string; next: string }; code_verifier: string }>(
          "DELETE FROM oauth_states WHERE state = $1 AND kind = 'gcal' AND expires_at > now() RETURNING data, code_verifier",
          [state],
        )
      : [];
    if (!row) return reply.redirect(`${config.basePath}/boards?calendar_error=expired`);
    const back = (status: string) => reply.redirect(`${config.basePath}${row.data.next}${row.data.next.includes("?") ? "&" : "?"}calendar=${status}`);
    // the same person who started must finish (their session cookie came back with the redirect)
    if (!user || user.id !== row.data.userId) return back("wrong_user");
    if (typeof q.error === "string" || typeof q.code !== "string") return back("cancelled");
    try {
      const a = await boardAccess(db, row.data.boardId, user.id);
      if (!a || !atLeast(a.role, "editor")) return back("forbidden");
      const creds = await googleExchangeCode(cal.google!, q.code, googleRedirect, row.code_verifier);
      const p = new GoogleProvider(cal.google!, creds, async () => {});
      const name = await p.name("primary");
      await create(row.data.boardId, row.data.calId, user.id, "google", `Google: ${name}`, cal.seal(creds), "primary");
      return back("linked");
    } catch (e) {
      req.log.warn(e, "google calendar link failed");
      return back("failed");
    }
  });

  /**
   * Google push notifications (events.watch). Google sends no body and no CSRF
   * header; the channel token (checked against its hash) is what proves the
   * call is genuine. Always 200, so Google does not retry into a storm.
   */
  app.post("/api/calendar/google/notify", async (req, reply) => {
    const h = (n: string) => String(req.headers[n] ?? "").slice(0, 300);
    const channel = h("x-goog-channel-id");
    if (channel) await cal.notified(channel, h("x-goog-channel-token"), h("x-goog-resource-state")).catch(() => false);
    return reply.code(200).send();
  });

  // ---- CalDAV (iCloud and others) ----

  /** Log in and list the account's calendars, so the person can pick one. */
  app.post("/api/boards/:id/calendars/:calId/links/caldav/discover", async (req) => {
    const user = requireUser(req);
    const { id, calId } = parse(params, req.params);
    await editor(id, user.id);
    void calId;
    if (!davTries.take(user.id)) fail(429, "too_many_attempts", "しばらく待ってから試してください");
    const b = parse(davBody, req.body);
    const p = new CalDavProvider({ url: b.url ?? ICLOUD_URL, username: b.username, password: b.password }, config.allowPrivateFetch === true);
    try {
      return { calendars: (await p.calendars()).filter((c) => !c.readOnly).map((c) => ({ url: c.id, name: c.name })) };
    } catch (e) {
      fail(400, "caldav_failed", remoteMessage(e));
    }
  });

  app.post("/api/boards/:id/calendars/:calId/links/caldav", async (req) => {
    const user = requireUser(req);
    const { id, calId } = parse(params, req.params);
    await editor(id, user.id);
    if (!davTries.take(user.id)) fail(429, "too_many_attempts", "しばらく待ってから試してください");
    const b = parse(davBody.extend({ calendarUrl: z.string().url().max(1000) }), req.body);
    const creds = { url: b.url ?? ICLOUD_URL, username: b.username, password: b.password };
    const p = new CalDavProvider(creds, config.allowPrivateFetch === true);
    let name: string;
    try {
      name = await p.checkCalendar(b.calendarUrl);
    } catch (e) {
      return fail(400, "caldav_failed", remoteMessage(e));
    }
    const label = new URL(creds.url).hostname.endsWith("icloud.com") ? "iCloud" : new URL(creds.url).hostname;
    const linkId = await create(id, calId, user.id, "caldav", `${label}: ${name}`, cal.seal(creds), b.calendarUrl);
    return { id: linkId };
  });

  // a read-only iCal (.ics) URL (M8, D60): checked by fetching it once
  app.post("/api/boards/:id/calendars/:calId/links/ics", async (req) => {
    const user = requireUser(req);
    const { id, calId } = parse(params, req.params);
    await editor(id, user.id);
    if (!davTries.take(user.id)) fail(429, "too_many_attempts", "しばらく待ってから試してください");
    const b = parse(z.object({ url: z.string().trim().min(8).max(1000).refine((u) => /^(https?|webcals?):\/\//i.test(u), "https または webcal の URL"), name: z.string().trim().max(100).optional() }), req.body);
    let text: string;
    try {
      text = await fetchIcs(b.url, config.allowPrivateFetch === true);
    } catch (e) {
      return fail(400, "ics_failed", remoteMessage(e));
    }
    const name = b.name || icsName(text) || new URL(icsHttpUrl(b.url)).hostname;
    // the URL may carry a secret token: it is stored sealed, like a password, and never shown
    const linkId = await create(id, calId, user.id, "ics", `iCal: ${name}`, cal.seal({ url: icsHttpUrl(b.url) }), "ics");
    return { id: linkId };
  });

  // ---- one link ----

  app.patch("/api/boards/:id/calendars/:calId/links/:linkId", async (req) => {
    const user = requireUser(req);
    const { id, calId, linkId } = parse(linkParams, req.params);
    await editor(id, user.id);
    const l = await link(id, calId, linkId);
    const b = parse(z.object({ privacyMode: privacy.optional(), color: z.enum(HUE_IDS).nullable().optional() }), req.body);
    if (b.privacyMode) await db.query("UPDATE calendar_links SET privacy_mode = $2 WHERE id = $1", [l.id, b.privacyMode]);
    if (b.color !== undefined) await db.query("UPDATE calendar_links SET color = $2 WHERE id = $1", [l.id, b.color]);
    if (b.color !== undefined) sync.broadcast(id, { type: "calendar", calendarId: calId });
    return { ok: true };
  });

  app.post("/api/boards/:id/calendars/:calId/links/:linkId/sync", async (req) => {
    const user = requireUser(req);
    const { id, calId, linkId } = parse(linkParams, req.params);
    await editor(id, user.id);
    const l = await link(id, calId, linkId);
    // a stopped link starts again when its owner (still an editor) asks
    if (l.status === "disconnected" && l.account_user_id === user.id) await db.query("UPDATE calendar_links SET status = 'ok', error = NULL WHERE id = $1", [l.id]);
    try {
      const r = await cal.run(l.id);
      const now = await db.one<LinkRow>("SELECT * FROM calendar_links WHERE id = $1", [l.id]);
      return { result: r, link: linkJson(now!, user.id) };
    } catch (e) {
      fail(502, "sync_failed", remoteMessage(e));
    }
  });

  /** Unlink: events stay on the board as plain board events, except occurrences of external series. */
  app.delete("/api/boards/:id/calendars/:calId/links/:linkId", async (req) => {
    const user = requireUser(req);
    const { id, calId, linkId } = parse(linkParams, req.params);
    const a = await editor(id, user.id);
    const l = await link(id, calId, linkId);
    if (l.account_user_id !== user.id && a.role !== "owner") fail(403, "forbidden", "連携を解除できるのは接続した人とボードのオーナーです");
    await cal.unwatch(l).catch(() => {});
    await db.tx(async (q) => {
      // a read-only feed leaves nothing behind; other links leave their single events as board events
      if (l.provider === "ics") await q.query("DELETE FROM calendar_events WHERE link_id = $1", [l.id]);
      await q.query("DELETE FROM calendar_events WHERE link_id = $1 AND recurring", [l.id]);
      await q.query("UPDATE calendar_events SET link_id = NULL, external_id = NULL, external_etag = NULL, external_updated_at = NULL, dirty = false WHERE link_id = $1", [l.id]);
      await q.query("DELETE FROM calendar_links WHERE id = $1", [l.id]);
    });
    return { ok: true };
  });
}
