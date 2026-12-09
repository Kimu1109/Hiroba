import { createBoardServer } from "./board-server.ts";

const port = Number(process.env.PORT ?? 1234);
const { server } = createBoardServer({ port, dataDir: process.env.DATA_DIR ?? "./data", log: true });
await server.listen();
console.log(`[hiroba] sync server on ws://localhost:${port}  (stats: http://localhost:${port}/stats)`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, async () => { await server.destroy(); process.exit(0); });
