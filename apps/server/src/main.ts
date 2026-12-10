import { loadConfig } from "./config.ts";
import { buildServer } from "./app.ts";

const config = loadConfig();
const server = await buildServer(config);
await server.app.listen({ port: config.port, host: config.host });

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    server.app.log.info("shutting down");
    await server.close();
    process.exit(0);
  });
}
