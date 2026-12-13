/**
 * Single sign-on with any OpenID Connect provider (D31): authorization code
 * flow with PKCE, state and nonce.
 *
 *   GET /api/auth/oidc/start?next=/path   → redirect to the provider
 *   GET /api/auth/oidc/callback           ← provider redirects back here
 *
 * Accounts: a known (issuer, sub) logs in to its account. Otherwise an account
 * with the same e-mail is linked only when the provider says the address is
 * verified; failing that a new account is made (if OIDC_ALLOW_SIGNUP, the
 * default: whoever runs the provider decides who may log in). OIDC accounts
 * have no password until their owner sets one.
 *
 * The state is also kept in a short-lived cookie and must match on return, so
 * nobody can hand someone else a callback URL that logs them in as the attacker.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import * as client from "openid-client";
import { z } from "zod";
import { Auth, SESSION_COOKIE, SESSION_DAYS } from "../auth.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";

const STATE_COOKIE = "hiroba_oidc";
const TTL_MIN = 10;

/** Only same-site paths: never "//host" or "/\\host" (which browsers treat as another site). */
export const safeNext = (n: unknown) => (typeof n === "string" && /^\/(?![/\\])[^\s]*$/.test(n) && n.length < 500 ? n : "/boards");

const isLoopback = (u: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);

export function oidcRoutes(app: FastifyInstance, db: Db, auth: Auth, config: Config) {
  const o = config.oidc;
  if (!o) return;
  const issuer = new URL(o.issuer);
  const redirectUri = `${config.publicUrl}/api/auth/oidc/callback`;
  // plain http is only accepted for a provider on this machine (development, tests)
  const insecure = issuer.protocol === "http:" && isLoopback(issuer);
  let discovered: Promise<client.Configuration> | null = null;
  const configuration = () => {
    discovered ??= client
      .discovery(issuer, o.clientId, o.clientSecret || undefined, o.clientSecret ? undefined : client.None(), insecure ? { execute: [client.allowInsecureRequests] } : undefined)
      .catch((e) => {
        discovered = null; // try again next time
        throw e;
      });
    return discovered;
  };

  const back = (reply: FastifyReply, error: string) => reply.redirect(`${config.basePath}/login?sso_error=${encodeURIComponent(error)}`);

  app.get("/api/auth/oidc/start", async (req, reply) => {
    const next = safeNext((req.query as { next?: unknown }).next);
    let cfg: client.Configuration;
    try {
      cfg = await configuration();
    } catch (e) {
      req.log.error(e, "oidc discovery failed");
      return back(reply, "provider_unreachable");
    }
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    await db.query("DELETE FROM oauth_states WHERE expires_at < now()");
    await db.query(
      `INSERT INTO oauth_states (state, kind, data, code_verifier, expires_at) VALUES ($1, 'oidc', $2, $3, now() + interval '${TTL_MIN} minutes')`,
      [state, JSON.stringify({ nonce, next }), verifier],
    );
    reply.setCookie(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: config.secureCookies, path: `${config.basePath}/api/auth/oidc`, maxAge: TTL_MIN * 60 });
    const url = client.buildAuthorizationUrl(cfg, {
      redirect_uri: redirectUri,
      scope: o.scopes,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    return reply.redirect(url.href);
  });

  app.get("/api/auth/oidc/callback", async (req, reply) => {
    const q = req.query as { state?: unknown; error?: unknown };
    const state = typeof q.state === "string" ? q.state : "";
    const cookieState = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, { path: `${config.basePath}/api/auth/oidc` });
    if (typeof q.error === "string") return back(reply, q.error === "access_denied" ? "cancelled" : "provider_error");
    if (!state || state !== cookieState) return back(reply, "state_mismatch");
    const [row] = await db.query<{ data: { nonce: string; next: string }; code_verifier: string }>(
      "DELETE FROM oauth_states WHERE state = $1 AND kind = 'oidc' AND expires_at > now() RETURNING data, code_verifier",
      [state],
    );
    if (!row) return back(reply, "expired");

    let claims: client.IDToken;
    try {
      const cfg = await configuration();
      // (req.url has the base path taken off; the provider redirected to PUBLIC_URL + path)
      const current = new URL(config.publicUrl + req.url);
      const tokens = await client.authorizationCodeGrant(cfg, current, {
        pkceCodeVerifier: row.code_verifier,
        expectedState: state,
        expectedNonce: row.data.nonce,
        idTokenExpected: true,
      });
      claims = tokens.claims()!;
    } catch (e) {
      req.log.warn(e, "oidc code exchange failed");
      return back(reply, "provider_error");
    }

    const parsed = z
      .object({
        sub: z.string().min(1).max(255),
        email: z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+$/).optional(),
        email_verified: z.union([z.boolean(), z.literal("true"), z.literal("false")]).optional(),
        name: z.string().max(200).optional(),
        preferred_username: z.string().max(200).optional(),
      })
      .safeParse(claims);
    if (!parsed.success) return back(reply, "bad_claims");
    const c = parsed.data;
    const provider = issuer.href;
    const verified = c.email_verified === true || c.email_verified === "true";
    const displayName = (c.name || c.preferred_username || c.email?.split("@")[0] || "ユーザー").trim().slice(0, 60) || "ユーザー";

    let userId: string | null = null;
    const known = await db.one<{ user_id: string }>("SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2", [provider, c.sub]);
    if (known) userId = known.user_id;
    else if (c.email) {
      const same = await db.one<{ id: string }>("SELECT id FROM users WHERE email = $1", [c.email]);
      if (same) {
        // an existing account is only taken over on the provider's word that the address is theirs
        if (!verified) return back(reply, "email_unverified");
        userId = same.id;
      } else if (o.allowSignup || (await auth.userCount()) === 0) {
        userId = (await auth.createExternalUser(c.email, displayName)).id;
      } else return back(reply, "signup_disabled");
      await db.query("INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [provider, c.sub, userId, c.email]);
    } else return back(reply, "no_email");

    // the provider vouches for the address (D68): mail may go there without a check of our own
    if (verified && c.email) await db.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1 AND email = $2", [userId, c.email]);
    const user = await db.one<{ disabled_at: Date | null }>("SELECT disabled_at FROM users WHERE id = $1", [userId]);
    if (!user || user.disabled_at) return back(reply, "disabled");
    reply.setCookie(SESSION_COOKIE, await auth.createSession(userId, req.headers["user-agent"]), {
      httpOnly: true,
      sameSite: "lax",
      secure: config.secureCookies,
      path: config.basePath || "/",
      maxAge: SESSION_DAYS * 86400,
    });
    return reply.redirect(config.basePath + safeNext(row.data.next));
  });
}
