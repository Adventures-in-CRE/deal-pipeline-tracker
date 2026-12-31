// Starts the real MCP server (apps/mcp) on this computer against a throwaway database with the samples loaded,
// signed in as the agent through a stand-in check, plus the real people API (apps/api) signed in as a listed person,
// then runs one of our scripts against them with MCP_URL and API_URL set.
//   node tests/mcp/run-local.mjs tests/mcp/hidden-chars.mjs [owner SQL to apply first]
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import pg from "pg";
import { startTestServer } from "../../packages/core/src/testing.ts";
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "../.."), core = join(root, "packages/core");
const [script, ownerSql] = process.argv.slice(2);
const { createPipeline } = await import("../../packages/core/dist/index.js");
const { createHttpServer } = await import("../../apps/mcp/src/http.ts");
const free = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await free(), apiPort = await free();
const origin = `http://127.0.0.1:${port}`, apiOrigin = `http://localhost:${apiPort}`;
const { createApp } = await import("../../apps/api/src/app.ts");
const { serve } = await import(pathToFileURL(createRequire(join(root, "apps/api/package.json")).resolve("@hono/node-server")).href);
const db = await startTestServer();
let code = 1;
try {
  const urls = await db.createDatabase();
  const load = spawnSync(process.execPath, [join(core, "src/cli/import-samples.ts"), join(root, "data/sample-deals.json")], { cwd: core, env: { ...process.env, DATABASE_URL_OWNER: urls.owner }, encoding: "utf8" });
  if (load.status) throw new Error(load.stdout + load.stderr);
  if (ownerSql) { const o = new pg.Client({ connectionString: urls.owner }); await o.connect(); await o.query(ownerSql); await o.end(); }
  const pipeline = createPipeline({ connectionString: urls.agent, poolSize: 3 });
  const app = createHttpServer({ pipeline, verify: async () => ({ ok: true, by: { kind: "service_token", id: "local-test" } }), publicOrigin: origin, allowedOrigins: [origin], log: () => {} });
  await new Promise((r) => app.server.listen(port, "127.0.0.1", r));
  // The people API, signed in as the first listed person in this throwaway database.
  const people = createPipeline({ connectionString: urls.human, poolSize: 3 });
  const o = new pg.Client({ connectionString: urls.owner }); await o.connect(); const listed = (await o.query("select email from app.people where active order by role desc, email limit 1")).rows[0].email; await o.end();
  const api = serve({ fetch: createApp({ pipeline: people, identify: async () => listed, publicOrigin: apiOrigin, webRoot: ".", logError: () => {} }).fetch, hostname: "127.0.0.1", port: apiPort });
  code = await new Promise((r) => { const c = spawn(process.execPath, [script], { stdio: "inherit", env: { ...process.env, MCP_URL: `${origin}/mcp`, API_URL: apiOrigin } }); c.on("close", r); });
  await app.close(); await pipeline.close(); api.close(); await people.close();
} finally { await db.stop(); }
process.exitCode = code;
