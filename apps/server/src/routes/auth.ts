import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Auth, AuthError, RateLimiter, SESSION_COOKIE, SESSION_DAYS } from "../auth.ts";
import type { Config } from "../config.ts";
import { fail, parse, requireUser } from "../http.ts";

const email = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+$/, "invalid email");
const password = z.string().min(8, "8文字以上").max(200);

export function authRoutes(app: FastifyInstance, auth: Auth, config: Config) {
  const loginByIp = new RateLimiter(50, 15 * 60_000);
  const loginByAccount = new RateLimiter(10, 15 * 60_000);
  const signupByIp = new RateLimiter(10, 60 * 60_000);

  const setSession = (reply: import("fastify").FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.secureCookies,
      path: "/",
      maxAge: SESSION_DAYS * 86400,
    });

  app.get("/api/me", async (req) => {
    const users = await auth.userCount();
    return {
      user: req.user,
      config: {
        // the very first account can always be created (it becomes the admin)
        allowSignup: config.allowSignup || users === 0,
        needsSetup: users === 0,
        assetsUrl: config.assetsUrl,
        maxUploadMb: config.maxUploadMb,
      },
    };
  });

  app.post("/api/auth/signup", async (req, reply) => {
    if (!signupByIp.take(req.ip)) fail(429, "too_many_attempts");
    const body = parse(z.object({ email, password, displayName: z.string().trim().min(1).max(60) }), req.body);
    if (!config.allowSignup && (await auth.userCount()) > 0) fail(403, "signup_disabled", "新規登録は管理者により無効化されています");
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
    const user = await auth.login(body.email, body.password);
    if (!user) fail(401, "bad_credentials", "メールアドレスまたはパスワードが違います");
    setSession(reply, await auth.createSession(user!.id, req.headers["user-agent"]));
    return { user };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    requireUser(req);
    await auth.deleteSession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });
}
