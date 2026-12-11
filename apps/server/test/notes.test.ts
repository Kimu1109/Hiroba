import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, type TestServer } from "./helpers.ts";

let t: TestServer;
const owner = new Client(null as never);
const viewer = new Client(null as never);
const visitor = new Client(null as never);
let boardId = "";

beforeAll(async () => {
  t = await startServer();
  for (const [c, n] of [[owner, "owner"], [viewer, "viewer"], [visitor, "visitor"]] as const) {
    Object.assign(c, { t });
    await c.signup(n);
  }
  boardId = (await owner.req("POST", "/api/boards", { title: "発表" })).json.board.id;
  const inv = await owner.req("POST", `/api/boards/${boardId}/invites`, { role: "viewer" });
  await viewer.req("POST", `/api/invites/${inv.json.invite.url.split("/invite/")[1]}/accept`);
  await owner.req("PATCH", `/api/boards/${boardId}`, { visibility: "public-view", slug: `notes-${Date.now()}` });
});
afterAll(() => t.stop());

describe("speaker notes", () => {
  it("are written by editors and read by members only", async () => {
    expect((await owner.req("PUT", `/api/boards/${boardId}/notes/f1`, { notes: "ここで質問を受ける" })).status).toBe(200);
    expect((await viewer.req("PUT", `/api/boards/${boardId}/notes/f1`, { notes: "x" })).status).toBe(403);
    expect((await viewer.req("GET", `/api/boards/${boardId}/notes`)).json).toEqual({ notes: { f1: "ここで質問を受ける" } });
    // a logged-in visitor of the public page, and anonymous people, cannot read them
    expect((await visitor.req("GET", `/api/boards/${boardId}/notes`)).status).toBe(404);
    expect((await new Client(t).req("GET", `/api/boards/${boardId}/notes`)).status).toBe(401);
  });

  it("empty notes are removed; length is limited", async () => {
    await owner.req("PUT", `/api/boards/${boardId}/notes/f1`, { notes: "  " });
    expect((await owner.req("GET", `/api/boards/${boardId}/notes`)).json).toEqual({ notes: {} });
    expect((await owner.req("PUT", `/api/boards/${boardId}/notes/f1`, { notes: "x".repeat(5001) })).status).toBe(400);
  });
});
