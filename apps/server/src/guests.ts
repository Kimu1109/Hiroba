/**
 * Anonymous guests (public-edit boards, D1/D16).
 * A guest is a random token in an HttpOnly cookie (only its hash is stored),
 * with a display name. Guests are created on demand, not on every visit.
 */
import type { Db } from "./db.ts";
import { newId, newToken, sha256 } from "./ids.ts";
import { readCookie } from "./auth.ts";

export const GUEST_COOKIE = "hiroba_guest";
export const GUEST_DAYS = 180;

export interface Guest {
  id: string;
  displayName: string;
}

const ADJ = ["そよかぜ", "ひだまり", "こもれび", "あおぞら", "ゆうやけ", "ほしぞら", "わたぐも", "さざなみ"];
const NOUN = ["うさぎ", "ことり", "きつね", "りす", "ねこ", "いるか", "ふくろう", "ぺんぎん"];

export function randomGuestName() {
  const r = () => Math.floor(Math.random() * 8);
  return `${ADJ[r()]}${NOUN[r()]}${Math.floor(Math.random() * 90 + 10)}`;
}

export class Guests {
  /** NG words (NG_WORDS, comma separated) refused in display names. */
  constructor(
    private readonly db: Db,
    private readonly ngWords: string[],
  ) {}

  async fromToken(token: string | undefined): Promise<Guest | null> {
    if (!token || token.length > 100) return null;
    const r = await this.db.one<{ id: string; display_name: string }>("SELECT id, display_name FROM guests WHERE token_hash = $1", [sha256(token)]);
    return r ? { id: r.id, displayName: r.display_name } : null;
  }

  fromCookieHeader(header: string | null | undefined) {
    return this.fromToken(readCookie(header, GUEST_COOKIE));
  }

  async create(ipHash: string): Promise<{ guest: Guest; token: string }> {
    const token = newToken();
    const guest = { id: `g_${newId()}`, displayName: randomGuestName() };
    await this.db.query("INSERT INTO guests (id, token_hash, display_name, ip_hash) VALUES ($1, $2, $3, $4)", [guest.id, sha256(token), guest.displayName, ipHash]);
    return { guest, token };
  }

  async touch(id: string, ipHash: string) {
    await this.db.query("UPDATE guests SET last_seen_at = now(), ip_hash = $2 WHERE id = $1", [id, ipHash]);
  }

  /** null when the name is acceptable, otherwise why not. */
  checkName(name: string): string | null {
    const n = name.normalize("NFKC").trim();
    if (n.length < 1 || n.length > 30) return "1〜30 文字にしてください";
    if (/[\p{Cc}\p{Cf}]/u.test(n)) return "使えない文字が含まれています";
    const lower = n.toLowerCase();
    if (this.ngWords.some((w) => w && lower.includes(w))) return "この名前は使えません";
    if (/^(admin|管理者|運営|hiroba)/i.test(n)) return "この名前は使えません";
    return null;
  }

  async rename(id: string, name: string) {
    await this.db.query("UPDATE guests SET display_name = $2 WHERE id = $1", [id, name.normalize("NFKC").trim()]);
  }
}
