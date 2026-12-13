/**
 * Local accounts and cookie sessions.
 * - Passwords: Argon2id (OWASP minimum parameters).
 * - Sessions: random 256-bit token in an HttpOnly cookie; only its SHA-256 is stored.
 */
import { hash, verify } from "@node-rs/argon2";
import type { Db } from "./db.ts";
import { newId, newToken, sha256 } from "./ids.ts";

export const SESSION_COOKIE = "hiroba_session";
export const SESSION_DAYS = 30;

export interface User {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  /** the screen's colours (D72) */
  theme?: "system" | "light" | "dark";
  /** the address is confirmed (D68) */
  emailVerified?: boolean;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  is_admin: boolean;
  [k: string]: unknown;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  isAdmin: r.is_admin,
  theme: (r.theme as User["theme"]) ?? "system",
  emailVerified: !!r.email_verified_at,
});

// Argon2id, m=19MiB t=2 p=1 (OWASP Password Storage Cheat Sheet)
const ARGON = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
// verified when the email is unknown, so timing does not reveal which emails exist
let dummyHash: Promise<string> | null = null;

export class Auth {
  constructor(private readonly db: Db) {}

  async signup(email: string, password: string, displayName: string): Promise<User> {
    const passwordHash = await hash(password, ARGON);
    // the first account on an instance becomes its administrator
    return this.db.tx(async (q) => {
      const [{ n }] = (await q.query<{ n: string }>("SELECT count(*)::text AS n FROM users")) as [{ n: string }];
      const rows = await q.query<UserRow>(
        `INSERT INTO users (id, email, display_name, password_hash, is_admin) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email) DO NOTHING RETURNING *`,
        [newId(), email, displayName, passwordHash, n === "0"],
      );
      if (!rows[0]) throw new AuthError("email_taken");
      return toUser(rows[0]);
    });
  }

  /** An account that signs in elsewhere (OIDC): no password until its owner sets one. */
  async createExternalUser(email: string, displayName: string): Promise<User> {
    return this.db.tx(async (q) => {
      const [{ n }] = (await q.query<{ n: string }>("SELECT count(*)::text AS n FROM users")) as [{ n: string }];
      const rows = await q.query<UserRow>(
        `INSERT INTO users (id, email, display_name, password_hash, is_admin) VALUES ($1, $2, $3, '!', $4)
         ON CONFLICT (email) DO NOTHING RETURNING *`,
        [newId(), email, displayName, n === "0"],
      );
      if (!rows[0]) throw new AuthError("email_taken");
      return toUser(rows[0]);
    });
  }

  async userCount(): Promise<number> {
    const r = await this.db.one<{ n: string }>("SELECT count(*)::text AS n FROM users");
    return Number(r?.n ?? 0);
  }

  async login(email: string, password: string): Promise<User | null> {
    const row = await this.db.one<UserRow>("SELECT * FROM users WHERE email = $1", [email]);
    if (!row) {
      dummyHash ??= hash("not-a-real-password", ARGON);
      await verify(await dummyHash, password).catch(() => false);
      return null;
    }
    // accounts created by an admin have no password until the reset link is used ("!")
    const hasPassword = row.password_hash.startsWith("$argon2");
    if (!hasPassword) {
      dummyHash ??= hash("not-a-real-password", ARGON);
      await verify(await dummyHash, password).catch(() => false);
      return null;
    }
    if (!(await verify(row.password_hash, password))) return null;
    if (row.disabled_at) throw new AuthError("disabled");
    return toUser(row);
  }

  async createSession(userId: string, userAgent?: string): Promise<string> {
    const token = newToken();
    await this.db.query(
      `INSERT INTO sessions (id_hash, user_id, expires_at, user_agent) VALUES ($1, $2, now() + ($3 || ' days')::interval, $4)`,
      [sha256(token), userId, String(SESSION_DAYS), userAgent?.slice(0, 300) ?? null],
    );
    return token;
  }

  async userFromToken(token: string | undefined): Promise<User | null> {
    if (!token || token.length > 100) return null;
    const row = await this.db.one<UserRow>(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`,
      [sha256(token)],
    );
    return row ? toUser(row) : null;
  }

  async userFromCookieHeader(header: string | null | undefined): Promise<User | null> {
    return this.userFromToken(readCookie(header, SESSION_COOKIE));
  }

  async deleteSession(token: string | undefined) {
    if (token) await this.db.query("DELETE FROM sessions WHERE id_hash = $1", [sha256(token)]);
  }

  async setPassword(userId: string, password: string) {
    await this.db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [userId, await hash(password, ARGON)]);
  }

  /** false for accounts that only sign in through SSO (or have not used their set-up link yet) */
  async hasPassword(userId: string): Promise<boolean> {
    const row = await this.db.one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [userId]);
    return !!row?.password_hash.startsWith("$argon2");
  }

  async checkPassword(userId: string, password: string): Promise<boolean> {
    const row = await this.db.one<UserRow>("SELECT * FROM users WHERE id = $1", [userId]);
    return !!row && row.password_hash.startsWith("$argon2") && (await verify(row.password_hash, password));
  }

  /** Log a user out everywhere (optionally keeping the current session). */
  async endSessions(userId: string, exceptToken?: string) {
    await this.db.query("DELETE FROM sessions WHERE user_id = $1 AND id_hash <> $2", [userId, exceptToken ? sha256(exceptToken) : ""]);
  }

  /** A one-time link to set a password (reset, or a new account made by an admin). */
  async createResetToken(userId: string, byUserId: string | null, hours = 24): Promise<string> {
    const token = newToken();
    await this.db.query("INSERT INTO password_resets (token_hash, user_id, created_by, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' hours')::interval)", [
      sha256(token), userId, byUserId, String(hours),
    ]);
    return token;
  }

  async resetTarget(token: string): Promise<{ userId: string; email: string } | null> {
    const r = await this.db.one<{ user_id: string; email: string }>(
      `SELECT r.user_id, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
        WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now() AND u.disabled_at IS NULL`,
      [sha256(token)],
    );
    return r ? { userId: r.user_id, email: r.email } : null;
  }

  async useResetToken(token: string) {
    await this.db.query("UPDATE password_resets SET used_at = now() WHERE token_hash = $1", [sha256(token)]);
  }

  async purgeExpired() {
    await this.db.query("DELETE FROM sessions WHERE expires_at < now()");
  }
}

export class AuthError extends Error {
  constructor(readonly code: "email_taken" | "disabled") {
    super(code);
  }
}

export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** Fixed-window in-memory rate limiter (single process). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Returns false when the key is over the limit. */
  take(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      if (this.hits.size > 50_000) this.sweep(now);
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }

  private sweep(now: number) {
    for (const [k, h] of this.hits) if (h.reset < now) this.hits.delete(k);
  }
}
