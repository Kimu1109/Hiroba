/** Test harness: a real server on a throwaway PostgreSQL database. */
import { basePathOf } from "../src/base.ts";
import pg from "pg";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import WS from "ws";
import * as Y from "yjs";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { buildServer, type HirobaServer } from "../src/app.ts";
import type { Config } from "../src/config.ts";

const BASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://hiroba:hiroba@127.0.0.1:5432/hiroba";

export interface TestServer {
  server: HirobaServer;
  http: string;
  ws: string;
  config: Config;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/** TEST_DB=pglite runs every test on the built-in database instead of a PostgreSQL server. */
const PGLITE = process.env.TEST_DB === "pglite";

export async function startServer(over: Partial<Config> = {}): Promise<TestServer> {
  const dbName = `hiroba_test_${randomBytes(6).toString("hex")}`;
  const dataDir = await mkdtemp(join(tmpdir(), "hiroba-test-"));
  let databaseUrl = `pglite:${join(dataDir, "db")}`;
  if (!PGLITE) {
    const admin = new pg.Client({ connectionString: BASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = new URL(BASE_URL);
    url.pathname = `/${dbName}`;
    databaseUrl = url.toString();
  }
  const config: Config = {
    port: 0,
    host: "127.0.0.1",
    publicUrl: "http://localhost:3000",
    databaseUrl,
    dataDir,
    webDist: "",
    allowSignup: true,
    maxUploadMb: 5,
    maxImportMb: 20,
    assetsUrl: "",
    secureCookies: false,
    log: false,
    appSecret: "test-secret",
    ngWords: ["ngword"],
    embedHosts: ["embed.example.org"],
    pluginCatalogs: [],
    templateCatalogs: [],
    fonts: "bundled",
    oidc: null,
    google: null,
    calendarPollMs: 0,
    calendarPushDelayMs: -1,
    basePath: "",
    smtpUrl: "",
    mailFrom: "Hiroba <hiroba@localhost>",
    ...over,
  };
  if (over.basePath === undefined) config.basePath = basePathOf(config.publicUrl);
  const t: TestServer = {
    server: null as unknown as HirobaServer,
    http: "",
    ws: "",
    config,
    async restart() {
      await t.server.close();
      await boot();
    },
    async stop() {
      await t.server.close();
      if (!PGLITE) {
        const a = new pg.Client({ connectionString: BASE_URL });
        await a.connect();
        await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await a.end();
      }
      await rm(dataDir, { recursive: true, force: true });
    },
  };
  async function boot() {
    t.server = await buildServer(config);
    await t.server.app.listen({ port: 0, host: "127.0.0.1" });
    const port = (t.server.app.server.address() as { port: number }).port;
    t.http = `http://127.0.0.1:${port}`;
    t.ws = `ws://127.0.0.1:${port}/sync`;
  }
  await boot();
  return t;
}

/** A browser-like API client that keeps the session cookie. */
export class Client {
  cookie = "";
  constructor(private readonly t: TestServer) {}

  async req<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.t.http + path, {
      method,
      headers: {
        ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" ? { "x-hiroba": "1" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!.includes("=;") ? "" : set.split(";")[0]!;
    const text = await res.text();
    let json: T;
    try {
      json = text ? JSON.parse(text) : (undefined as T);
    } catch {
      json = text as T;
    }
    return { status: res.status, json, headers: res.headers };
  }

  async signup(name: string) {
    const r = await this.req("POST", "/api/auth/signup", { email: `${name}@example.com`, password: "correct horse battery", displayName: name });
    if (r.status !== 200) throw new Error(`signup ${name}: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.user as { id: string };
  }

  /** Connect a Yjs client to a board with this client's cookie. */
  connect(boardId: string) {
    const doc = new Y.Doc();
    const cookie = this.cookie;
    const rejections: string[] = [];
    const closes: string[] = [];
    const events: { type: string; [k: string]: unknown }[] = []; // stateless pushes (chat, calendar)
    let authFailed = "";
    const Polyfill = class extends WS {
      constructor(u: string, p?: string | string[]) {
        super(u, p, { headers: cookie ? { cookie } : {} });
      }
    };
    // Node's built-in WebSocket cannot send a Cookie header; `ws` can
    const socket = new HocuspocusProviderWebsocket({ url: this.t.ws, WebSocketPolyfill: Polyfill });
    const inner = new HocuspocusProvider({
      websocketProvider: socket,
      name: boardId,
      document: doc,
      token: "",
      onStateless: ({ payload }) => {
        const m = JSON.parse(payload);
        if (m.type === "rejected") rejections.push(m.reason);
        else events.push(m);
      },
      onAuthenticationFailed: ({ reason }) => {
        authFailed = reason;
      },
      // Hocuspocus closes a document (not the socket) with a reason string
      onClose: ({ event }) => {
        closes.push(event.reason ?? "");
      },
    });
    inner.attach(); // a provider given its own socket does not attach by itself
    const synced = new Promise<void>((res) => inner.on("synced", () => res()));
    const provider = {
      destroy() {
        inner.destroy();
        socket.destroy();
      },
    };
    return { doc, provider, providerInner: inner, synced, rejections, closes, events, authFailed: () => authFailed };
  }
}

export const until = async (cond: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
