import { createPipeline } from "@deal-pipeline/core";
import { serve } from "@hono/node-server";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareAccess } from "./access.ts";
import { createApp } from "./app.ts";
import { loadConfig, type Config } from "./config.ts";

// Production entry point. Cloudflare Access is the only sign-in it knows; there is no switch for another.
let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const pipeline = createPipeline({ connectionString: config.databaseUrl, poolSize: 5 });
const app = createApp({
  pipeline,
  identify: cloudflareAccess({ teamDomain: config.accessTeamDomain, audience: config.accessAudience }),
  publicOrigin: config.publicOrigin,
  webRoot: relative(process.cwd(), fileURLToPath(new URL("../../web/dist", import.meta.url))) || ".",
});
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => console.log(`Listening on ${config.host}:${config.port}`));

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close(() => void pipeline.close().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
