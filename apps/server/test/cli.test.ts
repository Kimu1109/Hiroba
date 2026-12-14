import { afterAll, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli.ts";
import { Auth } from "../src/auth.ts";
import { Db } from "../src/db.ts";

// the command line on the built-in database (no server running)
const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "hiroba-cli-"));
  dirs.push(dir);
  const env = { DATA_DIR: dir, PUBLIC_URL: "https://hiroba.example" };
  const run = async (args: string, stdin = "") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(args.split(" "), env, { out: (l) => out.push(l), err: (l) => err.push(l), readStdin: async () => stdin });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const withDb = async <T>(fn: (db: Db, auth: Auth) => Promise<T>) => {
    const db = await Db.connect(`pglite:${join(dir, "db")}`);
    try {
      return await fn(db, new Auth(db));
    } finally {
      await db.close();
    }
  };
  return { dir, run, withDb };
}

describe("cli: user create", () => {
  it("creates accounts with a password or a set-up link; the first one is admin", async () => {
    const { run, withDb } = await setup();

    const a = await run("user create --email Admin@Example.com --name 管理 --password-stdin", "correct horse battery\n");
    expect(a.code, a.err).toBe(0);
    expect(a.out).toContain("[管理者]");

    const b = await run("user create --email bob@example.com");
    expect(b.code, b.err).toBe(0);
    expect(b.out).not.toContain("[管理者]");
    const link = b.out.match(/https:\/\/hiroba\.example\/reset\/(\S+)/);
    expect(link).toBeTruthy();

    const c = await run("user create --email carol@example.com --admin --password-stdin", "another long password");
    expect(c.code, c.err).toBe(0);
    expect(c.out).toContain("[管理者]");

    await withDb(async (db, auth) => {
      expect((await auth.login("admin@example.com", "correct horse battery"))?.isAdmin).toBe(true);
      expect((await auth.login("carol@example.com", "another long password"))?.isAdmin).toBe(true);
      const bob = await db.one<{ display_name: string; password_hash: string }>("SELECT * FROM users WHERE email = 'bob@example.com'");
      expect(bob).toMatchObject({ display_name: "bob", password_hash: "!" });
      // the printed link sets bob's password
      const target = await auth.resetTarget(link![1]!);
      expect(target?.email).toBe("bob@example.com");
    });
  });

  it("refuses bad input, a taken address, and a built-in database in use", async () => {
    const { dir, run } = await setup();
    expect((await run("user create")).code).toBe(2);
    expect((await run("user create --email nope")).code).toBe(2);
    expect((await run("user create --email x@example.com --password-stdin", "short")).code).toBe(2);
    expect((await run("user delete --email x@example.com")).code).toBe(2);

    expect((await run("user create --email x@example.com")).code).toBe(0);
    const again = await run("user create --email X@example.com");
    expect(again.code).toBe(1);
    expect(again.err).toContain("登録済み");

    await writeFile(join(dir, "db", "postmaster.pid"), "1");
    const busy = await run("user create --email y@example.com");
    expect(busy.code).toBe(1);
    expect(busy.err).toContain("使用中");
    expect((await run("user create --email y@example.com --force")).code).toBe(0);
  });
});
