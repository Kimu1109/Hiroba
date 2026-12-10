import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
beforeAll(async () => {
  t = await startServer({ allowSignup: false });
});
afterAll(() => t.stop());

describe("accounts", () => {
  it("lets the first user sign up as admin even when signup is disabled", async () => {
    const c = new Client(t);
    expect((await c.req("GET", "/api/me")).json.config.needsSetup).toBe(true);
    const r = await c.req("POST", "/api/auth/signup", { email: "Admin@Example.com", password: "correct horse battery", displayName: "admin" });
    expect(r.status).toBe(200);
    expect(r.json.user.isAdmin).toBe(true);
    expect(r.json.user.email).toBe("admin@example.com");
    expect(r.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(r.headers.get("set-cookie")).toMatch(/SameSite=Lax/i);
    const me = await c.req("GET", "/api/me");
    expect(me.json.user.displayName).toBe("admin");
    expect(me.json.config.allowSignup).toBe(false);
  });

  it("blocks further signups when ALLOW_SIGNUP is off", async () => {
    const r = await new Client(t).req("POST", "/api/auth/signup", { email: "x@example.com", password: "correct horse battery", displayName: "x" });
    expect(r.status).toBe(403);
  });

  it("logs in and out, and rejects wrong passwords", async () => {
    const c = new Client(t);
    expect((await c.req("POST", "/api/auth/login", { email: "admin@example.com", password: "wrong password!" })).status).toBe(401);
    expect((await c.req("POST", "/api/auth/login", { email: "nobody@example.com", password: "wrong password!" })).status).toBe(401);
    expect((await c.req("POST", "/api/auth/login", { email: "ADMIN@example.com", password: "correct horse battery" })).status).toBe(200);
    expect((await c.req("GET", "/api/boards")).status).toBe(200);
    const token = c.cookie;
    expect((await c.req("POST", "/api/auth/logout")).status).toBe(200);
    // the old cookie no longer works
    c.cookie = token;
    expect((await c.req("GET", "/api/boards")).status).toBe(401);
  });

  it("rate-limits login attempts per account", async () => {
    const c = new Client(t);
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await c.req("POST", "/api/auth/login", { email: "victim@example.com", password: "guess " + i })).status);
    expect(codes.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it("requires the CSRF header on state-changing requests", async () => {
    const c = new Client(t);
    const r = await c.req("POST", "/api/auth/login", { email: "admin@example.com", password: "correct horse battery" }, { "x-hiroba": "" });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("csrf");
  });
});

describe("boards, members and invites", () => {
  const owner = new Client(null as never);
  const bob = new Client(null as never);
  const eve = new Client(null as never);
  let boardId = "";
  let bobId = "";

  beforeAll(async () => {
    for (const c of [owner, bob, eve]) Object.assign(c, { t });
    t.config.allowSignup = true;
    await owner.signup("owner");
    bobId = (await bob.signup("bob")).id;
    await eve.signup("eve");
  });

  it("creates a private board only its owner can see", async () => {
    const r = await owner.req("POST", "/api/boards", { title: "企画会議" });
    expect(r.status).toBe(200);
    boardId = r.json.board.id;
    expect(r.json.board).toMatchObject({ title: "企画会議", visibility: "private", role: "owner" });
    expect((await owner.req("GET", "/api/boards")).json.boards.map((b: { id: string }) => b.id)).toContain(boardId);
    expect((await bob.req("GET", `/api/boards/${boardId}`)).status).toBe(404);
    expect((await new Client(t).req("GET", `/api/boards/${boardId}`)).status).toBe(404);
  });

  it("shares by link: anyone can view, nobody else can edit", async () => {
    expect((await bob.req("PATCH", `/api/boards/${boardId}`, { visibility: "link" })).status).toBe(404);
    expect((await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "link" })).status).toBe(200);
    expect((await new Client(t).req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("viewer");
    expect((await bob.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("viewer");
    expect((await bob.req("PATCH", `/api/boards/${boardId}`, { title: "hijack" })).status).toBe(403);
    // visibilities from later milestones are not accepted yet
    expect((await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-edit" })).status).toBe(400);
  });

  it("invites by link, never downgrades, and can be revoked", async () => {
    const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "editor" });
    expect(inv.status).toBe(200);
    const token = inv.json.invite.url.split("/invite/")[1];
    expect(inv.json.invite.url).toMatch(/^http:\/\/localhost:3000\/invite\//);
    expect((await bob.req("GET", `/api/invites/${token}`)).json.invite).toMatchObject({ boardTitle: "企画会議", role: "editor" });
    expect((await new Client(t).req("POST", `/api/invites/${token}/accept`)).status).toBe(401);
    expect((await bob.req("POST", `/api/invites/${token}/accept`)).json.boardId).toBe(boardId);
    expect((await bob.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("editor");
    expect((await bob.req("GET", "/api/boards")).json.boards).toHaveLength(1);

    // a viewer invite does not downgrade bob
    const v = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
    const vt = v.json.invite.url.split("/invite/")[1];
    await bob.req("POST", `/api/invites/${vt}/accept`);
    expect((await bob.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("editor");

    // the stored invite list never contains the token
    const list = await owner.req("GET", `/api/boards/${boardId}/invites`);
    expect(JSON.stringify(list.json)).not.toContain(token);
    await owner.req("DELETE", `/api/boards/${boardId}/invites/${inv.json.invite.id}`);
    expect((await eve.req("POST", `/api/invites/${token}/accept`)).status).toBe(404);
  });

  it("lists members (emails for the owner only), changes roles and removes members", async () => {
    const asOwner = await owner.req("GET", `/api/boards/${boardId}/members`);
    expect(asOwner.json.members.map((m: { role: string }) => m.role)).toEqual(["editor", "owner"]);
    expect(asOwner.json.members[0].email).toBe("bob@example.com");
    const asBob = await bob.req("GET", `/api/boards/${boardId}/members`);
    expect(asBob.json.members[0].email).toBeUndefined();

    expect((await bob.req("PATCH", `/api/boards/${boardId}/members/${bobId}`, { role: "viewer" })).status).toBe(403);
    expect((await owner.req("PATCH", `/api/boards/${boardId}/members/${bobId}`, { role: "viewer" })).status).toBe(200);
    expect((await bob.req("GET", `/api/boards/${boardId}`)).json.board.role).toBe("viewer");
    expect((await owner.req("DELETE", `/api/boards/${boardId}/members/${bobId}`)).status).toBe(200);
    expect((await bob.req("GET", "/api/boards")).json.boards).toHaveLength(0);
  });

  it("lets invite holders sign up even when signup is closed", async () => {
    t.config.allowSignup = false;
    try {
      const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
      const token = inv.json.invite.url.split("/invite/")[1];
      const body = { email: "invited@example.com", password: "correct horse battery", displayName: "invited" };
      const c = new Client(t);
      expect((await c.req("POST", "/api/auth/signup", body)).status).toBe(403);
      expect((await c.req("POST", "/api/auth/signup", { ...body, invite: "x".repeat(43) })).status).toBe(403);
      expect((await c.req("POST", "/api/auth/signup", { ...body, invite: token })).status).toBe(200);
      expect((await c.req("POST", `/api/invites/${token}/accept`)).json.boardId).toBe(boardId);
      // a revoked invite no longer opens signup
      await owner.req("DELETE", `/api/boards/${boardId}/invites/${inv.json.invite.id}`);
      const d = await new Client(t).req("POST", "/api/auth/signup", { ...body, email: "late@example.com", invite: token });
      expect(d.status).toBe(403);
    } finally {
      t.config.allowSignup = true;
    }
  });

  it("deletes a board (owner only)", async () => {
    expect((await bob.req("DELETE", `/api/boards/${boardId}`)).status).toBe(403); // link board: bob can view, not delete
    expect((await owner.req("DELETE", `/api/boards/${boardId}`)).status).toBe(200);
    expect((await owner.req("GET", `/api/boards/${boardId}`)).status).toBe(404);
  });
});
