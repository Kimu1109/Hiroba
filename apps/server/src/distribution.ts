/** Shared by plugin (M6) and template (M7) distribution: fetching catalogs and files, comparing versions. */
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { fail } from "./http.ts";
import { safeRequest } from "./net.ts";

/** GET something on the internet with the SSRF rules (https only, outside tests). */
export async function fetchPublic(config: Config, url: string, maxBytes: number, what: string): Promise<Buffer> {
  if (!/^https:\/\//i.test(url) && !config.allowPrivateFetch) fail(400, "https_only", `${what} は https の URL にしてください`);
  let r;
  try {
    r = await safeRequest(url, { maxBytes, timeoutMs: 15_000, allowPrivate: config.allowPrivateFetch === true });
  } catch (e) {
    return fail(502, "fetch_failed", `${what} を取得できません: ${(e as Error).message}`);
  }
  if (r.status !== 200) fail(502, "fetch_failed", `${what} を取得できません (HTTP ${r.status})`);
  if (r.truncated) fail(400, "too_large", `${what} が大きすぎます`);
  return r.body;
}

/** a > b for x.y.z versions */
export const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x![i]! !== y![i]!) return x![i]! > y![i]!;
  return false;
};

/** The catalog URLs an admin set (instance setting `key`), else the ones from the environment. */
export async function catalogUrls(db: Db, key: string, fallback: string[]): Promise<string[]> {
  const s = await db.one<{ value: string[] }>("SELECT value FROM instance_settings WHERE key = $1", [key]);
  return s?.value ?? fallback;
}
