/**
 * Command line for the server's operator: things to do without signing in.
 *
 *   node --import tsx apps/server/src/cli.ts user create --email a@example.com [--name 名前] [--admin] [--password-stdin]
 *
 * It reads the same settings as the server (DATABASE_URL, DATA_DIR, PUBLIC_URL).
 * Without --password-stdin the account has no password yet: a one-time set-up
 * link (24 hours) is printed, the same one the admin page hands out.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Auth, AuthError } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { email as emailSchema, password as passwordSchema } from "./routes/auth.ts";

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** everything on standard input (for --password-stdin) */
  readStdin(): Promise<string>;
}

const USAGE = `使い方:
  cli.ts user create --email <メールアドレス> [--name <表示名>] [--admin] [--password-stdin] [--force]

  --email           ログインに使うメールアドレス (必須)
  --name            表示名 (省略時はメールアドレスの @ より前)
  --admin           管理者にする (最初のアカウントは指定しなくても管理者)
  --password-stdin  パスワードを標準入力から読む。省略すると、本人がパスワードを決める
                    リンク (24 時間有効) を表示する
  --force           内蔵データベースが使用中に見えても続ける (サーバーが異常終了したあとだけ)`;

export async function runCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        email: { type: "string" },
        name: { type: "string" },
        admin: { type: "boolean", default: false },
        "password-stdin": { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (e) {
    io.err((e as Error).message);
    io.err(USAGE);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) {
    io.out(USAGE);
    return 0;
  }
  if (positionals.join(" ") !== "user create") {
    io.err(USAGE);
    return 2;
  }

  const email = emailSchema.safeParse(v.email ?? "");
  if (!email.success) {
    io.err("エラー: --email に正しいメールアドレスを指定してください");
    return 2;
  }
  const displayName = (v.name ?? email.data.split("@")[0]!).trim();
  if (!displayName || displayName.length > 60) {
    io.err("エラー: --name は 1〜60 文字にしてください");
    return 2;
  }
  let password: string | undefined;
  if (v["password-stdin"]) {
    const p = passwordSchema.safeParse((await io.readStdin()).replace(/\r?\n$/, ""));
    if (!p.success) {
      io.err("エラー: パスワードは 8〜200 文字にしてください");
      return 2;
    }
    password = p.data;
  }

  const config = loadConfig(env);
  if (config.databaseUrl.startsWith("pglite:") && !v.force) {
    // the built-in database belongs to one process: writing while the server runs would damage it
    const dir = config.databaseUrl.slice("pglite:".length).replace(/^\/\//, "");
    if (existsSync(join(dir, "postmaster.pid"))) {
      io.err("エラー: 内蔵データベースはサーバーが使用中です。サーバーを止めてから実行してください");
      io.err("  (例: docker compose stop app → docker compose run --rm app node --import tsx apps/server/src/cli.ts ... → docker compose start app)");
      io.err("  サーバーが異常終了して止まっているだけなら --force を付けてください");
      return 1;
    }
  }

  const db = await Db.connect(config.databaseUrl);
  try {
    await db.migrate();
    const auth = new Auth(db);
    let user;
    try {
      user = await auth.createUser(email.data, displayName, { password, admin: v.admin });
    } catch (e) {
      if (e instanceof AuthError) {
        io.err(`エラー: ${email.data} は登録済みです`);
        return 1;
      }
      throw e;
    }
    io.out(`ユーザーを作成しました: ${user.email} (${user.displayName})${user.isAdmin ? " [管理者]" : ""}`);
    io.out(`ID: ${user.id}`);
    if (password === undefined) {
      const token = await auth.createResetToken(user.id, null);
      io.out(`パスワード設定リンク (24 時間有効、1 回だけ使えます):`);
      io.out(`${config.publicUrl}/reset/${token}`);
    }
    return 0;
  } finally {
    await db.close();
  }
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runCli(process.argv.slice(2), process.env, {
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    readStdin: () => readAll(process.stdin),
  }).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    return 1;
  });
  process.exit(code);
}
