import { brandingOf } from "./branding.ts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Auth, AuthError, RateLimiter, SESSION_COOKIE, SESSION_DAYS } from "../auth.ts";
import type { Config } from "../config.ts";
import { fail, parse, requireUser } from "../http.ts";
import type { Db } from "../db.ts";
import { sha256 } from "../ids.ts";

export const email = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+$/, "invalid email");
export const password = z.string().min(8, "8文字以上").max(200);

export function authRoutes(app: FastifyInstance, auth: Auth, config: Config, db: Db, topBoardSlug: () => Promise<string | null>, allowSignup: () => Promise<boolean>, onUserLoggedOutEverywhere: (userId: string) => void) {
  /** A valid invite link lets its holder create an account even when signup is closed. */
  const inviteIsValid = async (token: string | undefined) =>
    !!token &&
    !!(await db.one(
      `SELECT 1 FROM invites i JOIN boards b ON b.id = i.board_id WHERE i.token_hash = $1 AND i.revoked_at IS NULL AND b.deleted_at IS NULL`,
      [sha256(token)],
    ));

  const loginByIp = new RateLimiter(50, 15 * 60_000);
  const loginByAccount = new RateLimiter(10, 15 * 60_000);
  const signupByIp = new RateLimiter(10, 60 * 60_000);

  const setSession = (reply: import("fastify").FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.secureCookies,
      path: config.basePath || "/",
      maxAge: SESSION_DAYS * 86400,
    });

  app.get("/api/me", async (req) => {
    const users = await auth.userCount();
    return {
      user: req.user,
      config: {
        // the very first account can always be created (it becomes the admin)
        allowSignup: (await allowSignup()) || users === 0,
        needsSetup: users === 0,
        // images are under the base path unless they have their own origin (ASSETS_URL)
        assetsUrl: config.assetsUrl || config.basePath,
        embedHosts: config.embedHosts,
        sso: config.oidc ? { name: config.oidc.name } : null,
        maxUploadMb: config.maxUploadMb,
        // mail can be sent (D68): "forgot my password", confirming one's address
        mail: !!(config.smtpUrl || config.mailTransport),
        // the public board shown at "/" (D13), if the admin set one
        topBoardSlug: await topBoardSlug(),
        // the site's name, logo, accent colour, favicon, public header / footer (D62)
        branding: await brandingOf(db),
      },
    };
  });

  app.post("/api/auth/signup", async (req, reply) => {
    if (!signupByIp.take(req.ip)) fail(429, "too_many_attempts");
    const body = parse(
      z.object({ email, password, displayName: z.string().trim().min(1).max(60), invite: z.string().max(100).optional() }),
      req.body,
    );
    if (!(await allowSignup()) && (await auth.userCount()) > 0 && !(await inviteIsValid(body.invite)))
      fail(403, "signup_disabled", "新規登録は管理者により無効化されています。招待リンクから登録してください");
    try {
      const user = await auth.signup(body.email, body.password, body.displayName);
      setSession(reply, await auth.createSession(user.id, req.headers["user-agent"]));
      return { user };
    } catch (e) {
      if (e instanceof AuthError) fail(409, "email_taken", "このメールアドレスは登録済みです");
      throw e;
    }
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = parse(z.object({ email, password: z.string().max(200) }), req.body);
    if (!loginByIp.take(req.ip) || !loginByAccount.take(`${req.ip}|${body.email}`)) fail(429, "too_many_attempts", "試行回数が多すぎます。しばらく待ってください");
    let user;
    try {
      user = await auth.login(body.email, body.password);
    } catch (e) {
      if (e instanceof AuthError) fail(403, "disabled", "このアカウントは管理者により無効化されています");
      throw e;
    }
    if (!user) fail(401, "bad_credentials", "メールアドレスまたはパスワードが違います");
    setSession(reply, await auth.createSession(user!.id, req.headers["user-agent"]));
    return { user };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    requireUser(req);
    await auth.deleteSession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: config.basePath || "/" });
    return { ok: true };
  });

  // ---- passwords ----

  app.get("/api/auth/password", async (req) => ({ hasPassword: await auth.hasPassword(requireUser(req).id) }));

  app.post("/api/auth/password", async (req, reply) => {
    const user = requireUser(req);
    const body = parse(z.object({ current: z.string().max(200), next: password }), req.body);
    if (!loginByAccount.take(`pw|${user.id}`)) fail(429, "too_many_attempts");
    // SSO-only accounts set their first password without one (they are logged in through the provider)
    if ((await auth.hasPassword(user.id)) && !(await auth.checkPassword(user.id, body.current))) fail(400, "bad_password", "今のパスワードが違います");
    await auth.setPassword(user.id, body.next);
    // other devices are logged out; this one stays logged in
    await auth.endSessions(user.id, req.cookies[SESSION_COOKIE]);
    onUserLoggedOutEverywhere(user.id);
    void reply;
    return { ok: true };
  });

  const tokenParam = z.object({ token: z.string().min(20).max(100) });

  app.get("/api/auth/reset/:token", async (req) => {
    const { token } = parse(tokenParam, req.params);
    const t = await auth.resetTarget(token);
    if (!t) fail(404, "reset_invalid", "このリンクは無効か、期限が切れています");
    return { email: t!.email };
  });

  app.post("/api/auth/reset/:token", async (req, reply) => {
    const { token } = parse(tokenParam, req.params);
    const body = parse(z.object({ password }), req.body);
    if (!loginByIp.take(req.ip)) fail(429, "too_many_attempts");
    const t = await auth.resetTarget(token);
    if (!t) fail(404, "reset_invalid", "このリンクは無効か、期限が切れています");
    await auth.setPassword(t!.userId, body.password);
    await auth.useResetToken(token);
    await auth.endSessions(t!.userId);
    onUserLoggedOutEverywhere(t!.userId);
    setSession(reply, await auth.createSession(t!.userId, req.headers["user-agent"]));
    return { ok: true };
  });
}
