/**
 * Email (M10, D68) and personal settings (D72):
 *   - the settings page: how notifications are mailed, the screen's colours
 *   - confirming one's address, stopping mail from a link (no login), one-click unsubscribe
 *   - "forgot my password" by mail
 *   - the admin's view of the mail queue and a test mail
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Auth, RateLimiter } from "../auth.ts";
import type { Db } from "../db.ts";
import type { Secrets } from "../secrets.ts";
import type { Mailer, UnsubscribeToken } from "../mailer.ts";
import { fail, parse, requireUser } from "../http.ts";

const token = z.object({ token: z.string().min(10).max(2000) });

/** "a***@example.com": enough to recognise one's address without showing it to whoever holds the link. */
const maskEmail = (e: string) => e.replace(/^(.)[^@]*(@.*)$/, "$1***$2");

const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export function emailRoutes(app: FastifyInstance, db: Db, auth: Auth, secrets: Secrets, mailer: Mailer) {
  const verifyByUser = new RateLimiter(3, 10 * 60_000);
  const forgotByIp = new RateLimiter(10, 60 * 60_000);
  const forgotByEmail = new RateLimiter(3, 60 * 60_000);

  // mail clients post one-click unsubscribes as a form (RFC 8058)
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, { form: String(body) }));

  // ---- settings ----
  app.get("/api/me/settings", async (req) => {
    const user = requireUser(req);
    const r = await db.one<{ email: string; email_verified_at: Date | null; notify_email: string; notify_excerpt: boolean; digest_hour: number; tz: string; theme: string }>(
      "SELECT email, email_verified_at, notify_email, notify_excerpt, digest_hour, tz, theme FROM users WHERE id = $1",
      [user.id],
    );
    const muted = await db.query<{ board_id: string; title: string }>(
      "SELECT m.board_id, b.title FROM email_mutes m JOIN boards b ON b.id = m.board_id AND b.deleted_at IS NULL WHERE m.user_id = $1 ORDER BY b.title",
      [user.id],
    );
    return {
      email: r!.email,
      emailVerified: !!r!.email_verified_at,
      notifyEmail: r!.notify_email,
      notifyExcerpt: r!.notify_excerpt,
      digestHour: r!.digest_hour,
      tz: r!.tz,
      theme: r!.theme,
      mailEnabled: mailer.enabled,
      mutedBoards: muted.map((m) => ({ id: m.board_id, title: m.title })),
    };
  });

  app.put("/api/me/settings", async (req) => {
    const user = requireUser(req);
    const b = parse(
      z
        .object({
          notifyEmail: z.enum(["instant", "digest", "off"]),
          notifyExcerpt: z.boolean(),
          digestHour: z.number().int().min(0).max(23),
          tz: z.string().max(64).refine(validTz, "unknown time zone"),
          theme: z.enum(["system", "light", "dark"]),
          /** boards whose mail to start again */
          unmute: z.array(z.string().min(1).max(64)).max(200),
        })
        .partial(),
      req.body,
    );
    const cols: [string, unknown][] = [];
    if (b.notifyEmail) cols.push(["notify_email", b.notifyEmail]);
    if (b.notifyExcerpt !== undefined) cols.push(["notify_excerpt", b.notifyExcerpt]);
    if (b.digestHour !== undefined) cols.push(["digest_hour", b.digestHour]);
    if (b.tz) cols.push(["tz", b.tz]);
    if (b.theme) cols.push(["theme", b.theme]);
    if (cols.length)
      await db.query(`UPDATE users SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`, [user.id, ...cols.map(([, v]) => v)]);
    if (b.unmute?.length) await db.query("DELETE FROM email_mutes WHERE user_id = $1 AND board_id = ANY($2)", [user.id, b.unmute]);
    return { ok: true };
  });

  // ---- confirming the address ----
  app.post("/api/me/email/verify", async (req) => {
    const user = requireUser(req);
    if (!mailer.enabled) fail(409, "mail_off", "このサーバーではメールを送れません");
    if (!verifyByUser.take(user.id)) fail(429, "too_many_attempts", "しばらく待ってからもう一度送ってください");
    await mailer.sendVerify(user.id, user.email);
    return { ok: true };
  });

  app.post("/api/email/verify/:token", async (req) => {
    const t = secrets.verifySigned<{ u: string; e: string; x: number }>("verify-email", parse(token, req.params).token);
    if (!t || t.x < Date.now()) fail(400, "verify_invalid", "このリンクは無効か、期限が切れています");
    // the link is for the address it was sent to: an address changed since then needs a new link
    const r = await db.query<{ email: string }>(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1 AND email = $2 AND disabled_at IS NULL RETURNING email",
      [t!.u, t!.e],
    );
    if (!r[0]) fail(400, "verify_invalid", "このリンクは無効か、期限が切れています");
    return { ok: true, email: r[0]!.email };
  });

  // ---- stopping mail (no login: the link itself is the permission) ----
  const unsubscribeTarget = async (raw: string) => {
    const t = secrets.verifySigned<UnsubscribeToken>("unsubscribe", raw);
    if (!t?.u) fail(400, "unsubscribe_invalid", "このリンクは無効です");
    const u = await db.one<{ email: string; notify_email: string }>("SELECT email, notify_email FROM users WHERE id = $1", [t!.u]);
    if (!u) fail(400, "unsubscribe_invalid", "このリンクは無効です");
    const board = t!.b ? await db.one<{ id: string; title: string }>("SELECT id, title FROM boards WHERE id = $1 AND deleted_at IS NULL", [t!.b]) : null;
    return { t: t!, u: u!, board };
  };

  app.get("/api/email/unsubscribe/:token", async (req) => {
    const { t, u, board } = await unsubscribeTarget(parse(token, req.params).token);
    const muted = board ? !!(await db.one("SELECT 1 FROM email_mutes WHERE user_id = $1 AND board_id = $2", [t.u, board.id])) : false;
    return { email: maskEmail(u.email), board: board ? { title: board.title, muted } : null, allOff: u.notify_email === "off" };
  });

  // from the page (scope chosen) or from a mail client's one-click button (form body, no scope: what the link was for)
  app.post("/api/email/unsubscribe/:token", async (req) => {
    const { t, board } = await unsubscribeTarget(parse(token, req.params).token);
    const body = (req.body ?? {}) as { scope?: unknown; form?: string };
    const scope = body.scope === "all" || body.scope === "board" ? body.scope : board ? "board" : "all";
    if (scope === "board" && board) await db.query("INSERT INTO email_mutes (user_id, board_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [t.u, board.id]);
    else await db.query("UPDATE users SET notify_email = 'off' WHERE id = $1", [t.u]);
    return { ok: true, scope: scope === "board" && board ? "board" : "all" };
  });

  // ---- "forgot my password" ----
  app.post("/api/auth/forgot", async (req) => {
    const { email } = parse(z.object({ email: z.string().trim().toLowerCase().max(254) }), req.body);
    if (!mailer.enabled) fail(409, "mail_off", "このサーバーではメールを送れません。管理者に再設定のリンクを発行してもらってください");
    if (!forgotByIp.take(req.ip)) fail(429, "too_many_attempts");
    // the same answer whether or not the address has an account (nobody learns who is registered)
    if (forgotByEmail.take(email)) {
      const u = await db.one<{ id: string; email: string }>(
        "SELECT id, email FROM users WHERE email = $1 AND email_verified_at IS NOT NULL AND disabled_at IS NULL",
        [email],
      );
      if (u) await mailer.sendReset(u.id, u.email, await auth.createResetToken(u.id, null, 1));
    }
    return { ok: true };
  });

  // ---- admin ----
  const admin = (req: Parameters<typeof requireUser>[0]) => {
    const u = requireUser(req);
    if (!u.isAdmin) fail(403, "forbidden", "管理者だけが使えます");
    return u;
  };

  app.get("/api/admin/email", async (req) => {
    admin(req);
    return mailer.status();
  });

  app.post("/api/admin/email/test", async (req) => {
    const u = admin(req);
    const { to } = parse(z.object({ to: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+$/).optional() }), req.body ?? {});
    if (!mailer.enabled) fail(409, "mail_off", "SMTP_URL が設定されていません");
    await mailer.sendTest(u.id, to ?? u.email);
    return { ok: true, status: await mailer.status() };
  });
}
