/**
 * The instance secret: APP_SECRET, or a random one created on first start and
 * kept in the database. Used to hash IP addresses (bans, logs) and to encrypt
 * stored credentials (external calendars).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from "node:crypto";
import type { Db } from "./db.ts";

export class Secrets {
  private constructor(private readonly key: Buffer) {}

  static async load(db: Db, fromEnv: string): Promise<Secrets> {
    let secret = fromEnv;
    if (!secret) {
      await db.query(
        `INSERT INTO instance_settings (key, value) VALUES ('secret', to_jsonb($1::text)) ON CONFLICT (key) DO NOTHING`,
        [randomBytes(32).toString("base64url")],
      );
      secret = (await db.one<{ value: string }>("SELECT value FROM instance_settings WHERE key = 'secret'"))!.value;
    }
    return new Secrets(scryptSync(secret, "hiroba", 32));
  }

  /** Keyed hash of an IP address: bans and logs never hold the address itself. */
  ipHash(ip: string): string {
    return createHmac("sha256", this.key).update(`ip:${ip}`).digest("base64url").slice(0, 22);
  }

  encrypt(plain: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  }

  decrypt(blob: Buffer): string {
    const d = createDecipheriv("aes-256-gcm", this.key, blob.subarray(0, 12));
    d.setAuthTag(blob.subarray(12, 28));
    return Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString("utf8");
  }
}
