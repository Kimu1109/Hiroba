/** Thin PostgreSQL layer: a pool, typed queries, transactions and migrations. */
import pg from "pg";
import { MIGRATIONS } from "./migrations.ts";

export type Row = Record<string, unknown>;

export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export class Db implements Queryable {
  readonly pool: pg.Pool;

  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 10 });
  }

  async query<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.pool.query(sql, params);
    return r.rows as T[];
  }

  async one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.query<T>(sql, params))[0];
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn({ query: async (sql, params = []) => (await c.query(sql, params)).rows });
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  /** Apply pending migrations in order, each in its own transaction. */
  async migrate(): Promise<string[]> {
    await this.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    // serialise concurrent starts (e.g. two containers) with an advisory lock
    const c = await this.pool.connect();
    const applied: string[] = [];
    try {
      await c.query("SELECT pg_advisory_lock(472001)");
      const done = new Set((await c.query("SELECT id FROM schema_migrations")).rows.map((r) => r.id as string));
      for (const m of MIGRATIONS) {
        if (done.has(m.id)) continue;
        await c.query("BEGIN");
        try {
          await c.query(m.sql);
          await c.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
          await c.query("COMMIT");
          applied.push(m.id);
        } catch (e) {
          await c.query("ROLLBACK");
          throw new Error(`migration ${m.id} failed: ${(e as Error).message}`);
        }
      }
    } finally {
      await c.query("SELECT pg_advisory_unlock(472001)").catch(() => {});
      c.release();
    }
    return applied;
  }

  close() {
    return this.pool.end();
  }
}
