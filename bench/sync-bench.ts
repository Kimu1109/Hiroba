/**
 * Sync benchmark (M0): latency, server-side guard cost and memory on a large board.
 *
 *   npx tsx bench/sync-bench.ts [--n 5000] [--clients 20] [--out bench/results/sync.json]
 *
 * Runs the real board server in-process and connects Hocuspocus clients over
 * WebSocket on localhost.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { writeFileSync } from "node:fs";
import { createBoardServer } from "../apps/server/src/board-server.ts";
import { seedBench } from "../apps/web/src/bench.ts";
import { BoardGuard, getWidgetsMap } from "@hiroba/shared";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const N = Number(arg("n", "5000"));
const CLIENTS = Number(arg("clients", "20"));
const OUT = arg("out", "bench/results/sync.json");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]! * 100) / 100;
};
const mb = () => Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
const gc = () => (globalThis as { gc?: () => void }).gc?.();

const boot = createBoardServer({ port: 0 });
await boot.server.listen();
const url = `ws://127.0.0.1:${boot.server.address.port}`;
const providers: HocuspocusProvider[] = [];

function connect(name: string, token: string) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url, name, document: doc, token });
  providers.push(provider);
  return { doc, provider, synced: new Promise<void>((r) => provider.on("synced", () => r())) };
}
const waitFor = async (cond: () => boolean, ms = 20_000) => {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setImmediate(r));
  }
};

const result: Record<string, unknown> = { n: N, clients: CLIENTS, date: new Date().toISOString() };

// 1. owner uploads a big board (one large update through the guard)
gc();
const heap0 = mb();
const owner = connect("big", "dev:owner:bench");
await owner.synced;
const local = new Y.Doc();
seedBench(local, N, "bench");
const bytes = Y.encodeStateAsUpdate(local);
result.docBytes = bytes.byteLength;
let t = performance.now();
Y.applyUpdate(owner.doc, bytes);
await waitFor(() => getWidgetsMap(boot.guards.get("big")!.shadow).size >= N);
result.uploadAndValidateMs = Math.round(performance.now() - t);
gc();
result.serverHeapForBoardMB = Math.round((mb() - heap0) * 10) / 10; // real + shadow (+ owner client doc in this process)

// 2. cold join: a new client syncs the whole board
t = performance.now();
const joiner = connect("big", "dev:editor:joiner");
await joiner.synced;
await waitFor(() => getWidgetsMap(joiner.doc).size >= N);
result.coldJoinMs = Math.round(performance.now() - t);

// 3. edit latency with many clients connected: A moves a widget, B sees it
const others = Array.from({ length: CLIENTS - 2 }, (_, i) => connect("big", `dev:viewer:v${i}`));
await Promise.all(others.map((o) => o.synced));
const a = owner;
const b = joiner;
const lat: number[] = [];
const ids = [...getWidgetsMap(a.doc).keys()].filter((k) => k.startsWith("w")).slice(0, 300);
for (const [i, id] of ids.entries()) {
  const m = getWidgetsMap(a.doc).get(id)!;
  const x = (m.get("x") as number) + 1 + i;
  const t0 = performance.now();
  a.doc.transact(() => {
    m.set("x", x);
    m.set("updatedBy", "bench");
    m.set("updatedAt", Date.now());
  });
  await waitFor(() => getWidgetsMap(b.doc).get(id)!.get("x") === x);
  lat.push(performance.now() - t0);
}
result.editLatencyMs = { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1) };

// 4. guard cost per update on this board (from the server's own timings)
const res = await fetch(`http://127.0.0.1:${boot.server.address.port}/stats`).then((r) => r.json());
result.guardCheckMicros = res.checkMicros;

// 5. rollback cost: rebuilding the shadow after a rejection
const g = boot.guards.get("big")!;
const rb: number[] = [];
for (let i = 0; i < 10; i++) {
  const t0 = performance.now();
  g.resync();
  rb.push(performance.now() - t0);
}
result.rollbackResyncMs = { p50: pct(rb, 0.5), max: pct(rb, 1) };

// 6. a standalone guard check on a single small edit, without the network
const real = BoardGuard.clone(owner.doc);
const guard = new BoardGuard(real);
const client = BoardGuard.clone(real);
const one: number[] = [];
for (let i = 0; i < 200; i++) {
  const sv = Y.encodeStateVector(real);
  const m = getWidgetsMap(client).get(`w${i}`)!;
  client.transact(() => {
    m.set("y", (m.get("y") as number) + 1);
    m.set("updatedBy", "bench");
  });
  const u = Y.encodeStateAsUpdate(client, sv);
  const r = guard.check(u, { role: "editor", userId: "bench" });
  if (!r.ok) throw new Error(r.reason);
  Y.applyUpdate(real, u);
  one.push(r.micros);
}
result.guardSingleEditMicros = { p50: pct(one, 0.5), p95: pct(one, 0.95) };

// 7. memory of one Y.Doc copy of this board (the server holds two: real + shadow)
gc();
const h0 = mb();
const copy = BoardGuard.clone(owner.doc);
gc();
result.heapPerDocCopyMB = Math.round((mb() - h0) * 10) / 10;
void copy;

// 8. rollback cost by board size
const scale: Record<number, number> = {};
for (const n of [500, 1000, 2000, 5000]) {
  const d = new Y.Doc();
  seedBench(d, n, "bench");
  const gd = new BoardGuard(d);
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) gd.resync();
  scale[n] = Math.round(((performance.now() - t0) / 5) * 10) / 10;
}
result.rollbackMsBySize = scale;

console.log(JSON.stringify(result, null, 2));
writeFileSync(OUT, JSON.stringify(result, null, 2));
providers.forEach((p) => p.destroy());
await boot.server.destroy();
process.exit(0);
