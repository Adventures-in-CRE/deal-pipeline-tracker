import { createPipeline } from "@deal-pipeline/core";
import { cloudflareAccess } from "./access.ts";
import { loadConfig, type Config } from "./config.ts";
import { createHttpServer, type Log } from "./http.ts";

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const log: Log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
const pipeline = createPipeline({ connectionString: config.databaseUrl, poolSize: 3 });
const app = createHttpServer({
  pipeline,
  verify: cloudflareAccess({ teamDomain: config.accessTeamDomain, audience: config.accessAudience }),
  publicOrigin: config.publicOrigin,
  allowedOrigins: config.allowedOrigins,
  log,
});
app.server.listen(config.port, config.host, () => log({ event: "listening", port: config.port }));

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10_000).unref();
    void app.close().then(() => pipeline.close()).then(() => process.exit(0));
  });
