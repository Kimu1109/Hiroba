/** Guest identity for public-edit boards: create on demand, rename. */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "../config.ts";
import { GUEST_COOKIE, GUEST_DAYS, type Guests } from "../guests.ts";
import type { Secrets } from "../secrets.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";

export function guestRoutes(app: FastifyInstance, guests: Guests, secrets: Secrets, config: Config) {
  const creating = new RateLimiter(20, 60 * 60_000); // new guest identities per IP per hour

  app.get("/api/guest", async (req) => ({ guest: req.guest }));

  /** Returns the current guest, creating one (and its cookie) if needed. */
  app.post("/api/guest", async (req, reply) => {
    if (req.user) fail(400, "logged_in", "ログイン中はゲストになれません");
    if (req.guest) return { guest: req.guest };
    if (!creating.take(req.ip)) fail(429, "too_many_guests", "しばらく待ってから試してください");
    const { guest, token } = await guests.create(secrets.ipHash(req.ip));
    reply.setCookie(GUEST_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.secureCookies, path: config.basePath || "/", maxAge: GUEST_DAYS * 86400 });
    return { guest };
  });

  app.patch("/api/guest", async (req) => {
    if (!req.guest) fail(401, "no_guest");
    const { displayName } = parse(z.object({ displayName: z.string().max(100) }), req.body);
    const why = guests.checkName(displayName);
    if (why) fail(400, "bad_name", why);
    await guests.rename(req.guest!.id, displayName);
    return { guest: { ...req.guest!, displayName: displayName.normalize("NFKC").trim() } };
  });
}
