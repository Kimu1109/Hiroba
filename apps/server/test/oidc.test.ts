import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { safeNext } from "../src/routes/oidc.ts";
import { Client, startServer, type TestServer } from "./helpers.ts";

/** A tiny OpenID provider: logs in whoever `who` says, at once. */
let issuer = "";
let idp: Server;
let key: CryptoKey;
let who = { sub: "alice-sub", email: "alice@example.com", email_verified: true as boolean | undefined, name: "Alice" };
let tamperNonce = false;
const codes = new Map<string, { challenge: string; nonce: string; user: typeof who; redirect: string }>();

async function startIdp() {
  const kp = await generateKeyPair("RS256");
  key = kp.privateKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  idp = createServer(async (req, res) => {
    const u = new URL(req.url!, issuer);
    const json = (o: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (u.pathname === "/.well-known/openid-configuration")
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    if (u.pathname === "/jwks") return json({ keys: [jwk] });
    if (u.pathname === "/authorize") {
      const q = u.searchParams;
      if (q.get("client_id") !== "hiroba" || q.get("code_challenge_method") !== "S256") return json({ error: "bad request" }, 400);
      const code = randomBytes(16).toString("hex");
      codes.set(code, { challenge: q.get("code_challenge")!, nonce: q.get("nonce")!, user: { ...who }, redirect: q.get("redirect_uri")! });
      return res.writeHead(302, { location: `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}` }).end();
    }
    if (u.pathname === "/token") {
      let body = "";
      for await (const c of req) body += c;
      const p = new URLSearchParams(body);
      // client_secret_basic or client_secret_post
      const auth = req.headers.authorization
        ? Buffer.from(req.headers.authorization.replace(/^Basic /, ""), "base64").toString()
        : `${p.get("client_id")}:${p.get("client_secret")}`;
      if (auth !== "hiroba:s3cret") return json({ error: "invalid_client" }, 401);
      const c = codes.get(p.get("code") ?? "");
      codes.delete(p.get("code") ?? "");
      const challenge = createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url");
      if (!c || challenge !== c.challenge || p.get("redirect_uri") !== c.redirect) return json({ error: "invalid_grant" }, 400);
      const { sub, ...rest } = c.user;
      const idToken = await new SignJWT({ ...rest, nonce: tamperNonce ? "other" : c.nonce })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(issuer)
        .setAudience("hiroba")
        .setSubject(sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(key);
      return json({ access_token: "at", token_type: "Bearer", id_token: idToken, expires_in: 300 });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => idp.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
}

let t: TestServer;

/** Walk the redirects like a browser: start → provider → callback. Returns where we end up and the session cookie. */
async function sso(next = "/boards", opts: { dropStateCookie?: boolean; replay?: boolean; server?: TestServer; base?: string } = {}) {
  const srv = opts.server ?? t;
  const start = await fetch(`${srv.http}${opts.base ?? ""}/api/auth/oidc/start?next=${encodeURIComponent(next)}`, { redirect: "manual" });
  const stateCookie = start.headers.getSetCookie().find((c) => c.startsWith("hiroba_oidc="))!.split(";")[0]!;
  const toIdp = start.headers.get("location")!;
  expect(toIdp.startsWith(`${issuer}/authorize?`)).toBe(true);
  const back = (await fetch(toIdp, { redirect: "manual" })).headers.get("location")!;
  const callback = back.replace("http://localhost:3000", srv.http);
  const headers: Record<string, string> = opts.dropStateCookie ? {} : { cookie: stateCookie };
  let r = await fetch(callback, { redirect: "manual", headers });
  if (opts.replay) r = await fetch(callback, { redirect: "manual", headers });
  const session = r.headers.getSetCookie().find((c) => c.startsWith("hiroba_session=") && !c.startsWith("hiroba_session=;"))?.split(";")[0] ?? "";
  return { location: r.headers.get("location")!, session, cookies: [...start.headers.getSetCookie(), ...r.headers.getSetCookie()], toIdp };
}
async function me(cookie: string) {
  const c = new Client(t);
  c.cookie = cookie;
  return (await c.req("GET", "/api/me")).json;
}

beforeAll(async () => {
  await startIdp();
  t = await startServer({
    allowSignup: false,
    oidc: { issuer, clientId: "hiroba", clientSecret: "s3cret", name: "社内アカウント", scopes: "openid email profile", allowSignup: true },
  });
  await new Client(t).signup("admin"); // first account
});
afterAll(async () => {
  await t.stop();
  idp.close();
});

describe("OIDC sign-in", () => {
  it("is advertised to the login page", async () => {
    expect((await me("")).config.sso).toEqual({ name: "社内アカウント" });
  });

  it("creates an account on first sign-in and logs in to it again later", async () => {
    const first = await sso("/b/xyz");
    expect(first.location).toBe("/b/xyz");
    const u1 = (await me(first.session)).user;
    expect(u1).toMatchObject({ email: "alice@example.com", displayName: "Alice", isAdmin: false });
    const again = await sso();
    expect(again.location).toBe("/boards");
    expect((await me(again.session)).user.id).toBe(u1.id);
    // no password of their own: password login is impossible
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "alice@example.com", password: "anything at all" })).status).toBe(401);
  });

  it("links an existing account only when the provider vouches for the address", async () => {
    const bob = new Client(t);
    await t.server.auth.signup("bob@example.com", "bob's password 1", "bob");
    who = { sub: "bob-sub", email: "bob@example.com", email_verified: undefined, name: "Bob" };
    expect((await sso()).location).toBe("/login?sso_error=email_unverified");
    who.email_verified = true;
    const r = await sso();
    expect((await me(r.session)).user.displayName).toBe("bob");
    void bob;
  });

  it("refuses a callback that this browser did not start, and refuses replays", async () => {
    who = { sub: "alice-sub", email: "alice@example.com", email_verified: true, name: "Alice" };
    expect(await sso("/boards", { dropStateCookie: true })).toMatchObject({ location: "/login?sso_error=state_mismatch", session: "" });
    // (even with the state cookie still at hand, a used state is gone)
    expect(await sso("/boards", { replay: true })).toMatchObject({ location: "/login?sso_error=expired" });
  });

  it("refuses a token whose nonce does not match", async () => {
    tamperNonce = true;
    expect(await sso()).toMatchObject({ location: "/login?sso_error=provider_error", session: "" });
    tamperNonce = false;
  });

  it("only goes back to paths on this site", () => {
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "", "/a b"]) expect(safeNext(bad), bad).toBe("/boards");
    expect(safeNext("/s/top?x=1")).toBe("/s/top?x=1");
  });

  it("honours OIDC_ALLOW_SIGNUP=false and disabled accounts", async () => {
    t.config.oidc!.allowSignup = false;
    who = { sub: "carol-sub", email: "carol@example.com", email_verified: true, name: "Carol" };
    expect((await sso()).location).toBe("/login?sso_error=signup_disabled");
    t.config.oidc!.allowSignup = true;

    who = { sub: "alice-sub", email: "alice@example.com", email_verified: true, name: "Alice" };
    const alice = (await me((await sso()).session)).user;
    await t.server.db.query("UPDATE users SET disabled_at = now() WHERE id = $1", [alice.id]);
    expect(await sso()).toMatchObject({ location: "/login?sso_error=disabled", session: "" });
  });
});

describe("passwords for SSO accounts", () => {
  it("can set a first password without a current one", async () => {
    who = { sub: "dave-sub", email: "dave@example.com", email_verified: true, name: "Dave" };
    const c = new Client(t);
    c.cookie = (await sso()).session;
    expect((await c.req("GET", "/api/auth/password")).json).toEqual({ hasPassword: false });
    expect((await c.req("POST", "/api/auth/password", { current: "", next: "dave's own password" })).status).toBe(200);
    expect((await c.req("GET", "/api/auth/password")).json).toEqual({ hasPassword: true });
    // from now on the current password is required
    expect((await c.req("POST", "/api/auth/password", { current: "", next: "another password 2" })).status).toBe(400);
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "dave@example.com", password: "dave's own password" })).status).toBe(200);
  });
});

describe("OIDC sign-in under a path (PUBLIC_URL=.../hiroba)", () => {
  it("sends the provider to the callback under the path and comes back to the app there", async () => {
    const sub = await startServer({
      publicUrl: "http://localhost:3000/hiroba",
      oidc: { issuer, clientId: "hiroba", clientSecret: "s3cret", name: "社内アカウント", scopes: "openid email profile", allowSignup: true },
    });
    try {
      await new Client(sub).signup("admin");
      who = { sub: "erin-sub", email: "erin@example.com", email_verified: true, name: "Erin" };
      const r = await sso("/b/xyz", { server: sub, base: "/hiroba" });
      expect(new URL(r.toIdp).searchParams.get("redirect_uri")).toBe("http://localhost:3000/hiroba/api/auth/oidc/callback");
      expect(r.location).toBe("/hiroba/b/xyz");
      expect(r.session).not.toBe("");
      expect(r.cookies.find((c) => c.startsWith("hiroba_oidc="))).toContain("Path=/hiroba/api/auth/oidc");
      expect(r.cookies.find((c) => c.startsWith("hiroba_session=") && !c.startsWith("hiroba_session=;"))).toContain("Path=/hiroba");
      // an error goes back to the login page under the path too
      await sub.server.auth.signup("frank@example.com", "frank's password 1", "frank");
      who = { sub: "frank-sub", email: "frank@example.com", email_verified: false, name: "Frank" };
      expect((await sso("/boards", { server: sub, base: "/hiroba" })).location).toBe("/hiroba/login?sso_error=email_unverified");
    } finally {
      who = { sub: "alice-sub", email: "alice@example.com", email_verified: true, name: "Alice" };
      await sub.stop();
    }
  });
});
