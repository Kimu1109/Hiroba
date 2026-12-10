import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, until, type TestServer } from "./helpers.ts";

let t: TestServer;
const admin = new Client(null as never);
const alice = new Client(null as never);
let aliceId = "";

beforeAll(async () => {
  t = await startServer({ allowSignup: false });
  Object.assign(admin, { t });
  Object.assign(alice, { t });
  await admin.signup("admin"); // first account: admin
  const u = await t.server.auth.signup("alice@example.com", "correct horse battery", "alice");
  aliceId = u.id;
  alice.cookie = `hiroba_session=${await t.server.auth.createSession(u.id)}`;
});
afterAll(() => t.stop());

describe("admin", () => {
  it("is for admins only", async () => {
    for (const p of ["/api/admin/overview", "/api/admin/users", "/api/admin/boards", "/api/admin/reports", "/api/admin/settings"])
      expect((await alice.req("GET", p)).status, p).toBe(403);
    const o = await admin.req("GET", "/api/admin/overview");
    expect(o.json).toMatchObject({ users: 2, disabledUsers: 0 });
    expect(o.json.dbBytes).toBeGreaterThan(0);
  });

  it("creates an account whose owner sets the password through a one-time link", async () => {
    const r = await admin.req("POST", "/api/admin/users", { email: "Bob@Example.com", displayName: "bob" });
    expect(r.status).toBe(200);
    const token = r.json.url.split("/reset/")[1];
    expect(r.json.url).toMatch(/^http:\/\/localhost:3000\/reset\//);
    // no password yet: login is impossible
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "bob@example.com", password: "anything goes here" })).status).toBe(401);
    const bob = new Client(t);
    expect((await bob.req("GET", `/api/auth/reset/${token}`)).json.email).toBe("bob@example.com");
    expect((await bob.req("POST", `/api/auth/reset/${token}`, { password: "short" })).status).toBe(400);
    expect((await bob.req("POST", `/api/auth/reset/${token}`, { password: "bob's new password" })).status).toBe(200);
    expect((await bob.req("GET", "/api/me")).json.user.email).toBe("bob@example.com"); // logged in
    expect((await new Client(t).req("POST", `/api/auth/reset/${token}`, { password: "again and again" })).status).toBe(404); // single use
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "bob@example.com", password: "bob's new password" })).status).toBe(200);
    expect((await admin.req("POST", "/api/admin/users", { email: "bob@example.com", displayName: "x" })).status).toBe(409);
  });

  it("disables an account: sessions end, connections close, login is refused", async () => {
    const board = (await alice.req("POST", "/api/boards", { title: "alice" })).json.board.id;
    const c = alice.connect(board);
    await c.synced;
    expect((await admin.req("PATCH", `/api/admin/users/${aliceId}`, { disabled: true })).status).toBe(200);
    await until(() => c.closes.includes("access changed"));
    c.provider.destroy();
    expect((await alice.req("GET", "/api/boards")).status).toBe(401);
    const login = await new Client(t).req("POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery" });
    expect(login.status).toBe(403);
    expect((await admin.req("GET", "/api/admin/users?q=alice")).json.users[0]).toMatchObject({ disabled: true, boards: 1 });
    await admin.req("PATCH", `/api/admin/users/${aliceId}`, { disabled: false });
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery" })).status).toBe(200);
  });

  it("protects admins from locking themselves out, and grants admin rights", async () => {
    const me = (await admin.req("GET", "/api/me")).json.user.id;
    expect((await admin.req("PATCH", `/api/admin/users/${me}`, { disabled: true })).status).toBe(400);
    expect((await admin.req("PATCH", `/api/admin/users/${me}`, { isAdmin: false })).status).toBe(400);
    await admin.req("PATCH", `/api/admin/users/${aliceId}`, { isAdmin: true });
    const a2 = new Client(t);
    await a2.req("POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery" });
    expect((await a2.req("GET", "/api/admin/overview")).status).toBe(200);
    await admin.req("PATCH", `/api/admin/users/${aliceId}`, { isAdmin: false });
  });

  it("issues reset links for existing users", async () => {
    const r = await admin.req("POST", `/api/admin/users/${aliceId}/reset`);
    const token = r.json.url.split("/reset/")[1];
    const c = new Client(t);
    expect((await c.req("POST", `/api/auth/reset/${token}`, { password: "a brand new secret" })).status).toBe(200);
    // the old password stops working; other sessions were ended
    expect((await new Client(t).req("POST", "/api/auth/login", { email: "alice@example.com", password: "correct horse battery" })).status).toBe(401);
    expect((await alice.req("GET", "/api/boards")).status).toBe(401);
    alice.cookie = c.cookie;
  });

  it("lets users change their own password, logging out their other devices", async () => {
    const other = new Client(t);
    await other.req("POST", "/api/auth/login", { email: "alice@example.com", password: "a brand new secret" });
    expect((await alice.req("POST", "/api/auth/password", { current: "wrong one", next: "yet another secret" })).status).toBe(400);
    expect((await alice.req("POST", "/api/auth/password", { current: "a brand new secret", next: "yet another secret" })).status).toBe(200);
    expect((await alice.req("GET", "/api/boards")).status).toBe(200); // this device stays
    expect((await other.req("GET", "/api/boards")).status).toBe(401); // the other is logged out
  });

  it("switches signup on and off without a restart", async () => {
    expect((await new Client(t).req("GET", "/api/me")).json.config.allowSignup).toBe(false);
    const s = await admin.req("PUT", "/api/admin/settings", { allowSignup: true });
    expect(s.json.allowSignup).toBe(true);
    const c = new Client(t);
    expect((await c.req("GET", "/api/me")).json.config.allowSignup).toBe(true);
    expect((await c.req("POST", "/api/auth/signup", { email: "carol@example.com", password: "correct horse battery", displayName: "carol" })).status).toBe(200);
    await admin.req("PUT", "/api/admin/settings", { allowSignup: false });
    expect((await new Client(t).req("POST", "/api/auth/signup", { email: "dan@example.com", password: "correct horse battery", displayName: "dan" })).status).toBe(403);
  });

  it("lists all boards and reports", async () => {
    const b = await admin.req("GET", "/api/admin/boards");
    expect(b.json.boards.some((x: { title: string; owner: string }) => x.title === "alice" && x.owner === "alice")).toBe(true);
    expect((await admin.req("GET", "/api/admin/reports")).json.reports).toEqual([]);
  });
});
