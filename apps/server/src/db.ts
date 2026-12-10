/**
 * Database layer: typed queries, transactions and migrations, over one of two drivers.
 *
 *   DATABASE_URL=postgres://...      a PostgreSQL server (the Docker Compose setup)
 *   DATABASE_URL=pglite:<directory>  PostgreSQL built into the app process (PGlite, WebAssembly):
 *                                    one container, no database server, data in that directory
 *   DATABASE_URL=pglite:memory       the same, in memory (tests)
 *
 * Both run the very same SQL. The PGlite driver makes its results look like
 * node-postgres ones (bytea as Buffer) and runs one statement at a time.
 */
import pg from "pg";
import { MIGRATIONS } from "./migrations.ts";

export type Row = Record<string, unknown>;

export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

type Locked = Queryable & { exec(sql: string): Promise<void> };

interface Driver {
  readonly kind: "postgres" | "pglite";
  query(sql: string, params: unknown[]): Promise<Row[]>;
  /** several statements, no parameters (migrations) */
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** run `fn` while holding the migration lock */
  locked<T>(fn: (q: Locked) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

class PgDriver implements Driver {
  readonly kind = "postgres";
  private readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 10 });
  }
  async query(sql: string, params: unknown[]) {
    return (await this.pool.query(sql, params)).rows as Row[];
  }
  async exec(sql: string) {
    await this.pool.query(sql);
  }
  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn({ query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as R[] });
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async locked<T>(fn: (q: Locked) => Promise<T>): Promise<T> {
    // serialise concurrent starts (e.g. two containers) with an advisory lock
    const c = await this.pool.connect();
    try {
      await c.query("SELECT pg_advisory_lock(472001)");
      return await fn({
        query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as R[],
        exec: async (sql) => void (await c.query(sql)),
      });
    } finally {
      await c.query("SELECT pg_advisory_unlock(472001)").catch(() => {});
      c.release();
    }
  }
  close() {
    return this.pool.end();
  }
}

type PGliteT = import("@electric-sql/pglite").PGlite;

/** node-postgres gives bytea as Buffer; PGlite as Uint8Array. Keep the rest of the code on Buffer. */
const asBuffers = (rows: Row[]) => {
  for (const r of rows) for (const k in r) if (r[k] instanceof Uint8Array && !Buffer.isBuffer(r[k])) r[k] = Buffer.from(r[k] as Uint8Array);
  return rows;
};

class PgliteDriver implements Driver {
  readonly kind = "pglite";
  // PGlite is single-connection: a transaction must not interleave with other queries
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(private readonly db: PGliteT) {}

  static async open(where: string) {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = where === "memory" ? await PGlite.create() : await PGlite.create(where);
    return new PgliteDriver(db);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }
  query(sql: string, params: unknown[]) {
    return this.serial(async () => asBuffers((await this.db.query<Row>(sql, params)).rows));
  }
  exec(sql: string) {
    return this.serial(async () => void (await this.db.exec(sql)));
  }
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return this.serial(() =>
      this.db.transaction(async (t) => fn({ query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => asBuffers((await t.query<Row>(sql, params)).rows) as R[] })),
    );
  }
  locked<T>(fn: (q: Locked) => Promise<T>): Promise<T> {
    // one process owns the data directory: no lock to take, but keep every other query out meanwhile
    return this.serial(() =>
      fn({
        query: async <R extends Row = Row>(sql: string, params: unknown[] = []) => asBuffers((await this.db.query<Row>(sql, params)).rows) as R[],
        exec: async (sql) => void (await this.db.exec(sql)),
      }),
    );
  }
  async close() {
    await this.chain;
    await this.db.close();
  }
}

export class Db implements Queryable {
  private constructor(private readonly driver: Driver) {}

  static async connect(url: string): Promise<Db> {
    if (url.startsWith("pglite:")) return new Db(await PgliteDriver.open(url.slice("pglite:".length).replace(/^\/\//, "") || "memory"));
    return new Db(new PgDriver(url));
  }

  get kind() {
    return this.driver.kind;
  }

  async query<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.driver.query(sql, params)) as T[];
  }

  async one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.query<T>(sql, params))[0];
  }

  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return this.driver.tx(fn);
  }

  /** Apply pending migrations in order, each in its own transaction. */
  async migrate(): Promise<string[]> {
    await this.driver.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    return this.driver.locked(async (c) => {
      const applied: string[] = [];
      const done = new Set((await c.query<{ id: string }>("SELECT id FROM schema_migrations")).map((r) => r.id));
      for (const m of MIGRATIONS) {
        if (done.has(m.id)) continue;
        await c.exec("BEGIN");
        try {
          await c.exec(m.sql);
          await c.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
          await c.exec("COMMIT");
          applied.push(m.id);
        } catch (e) {
          await c.exec("ROLLBACK");
          throw new Error(`migration ${m.id} failed: ${(e as Error).message}`);
        }
      }
      return applied;
    });
  }

  close() {
    return this.driver.close();
  }
}
