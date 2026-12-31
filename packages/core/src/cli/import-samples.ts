import { readFile } from "node:fs/promises";
import { importSamples } from "../importer.ts";
import { createPipeline } from "../service.ts";
import { system } from "../types.ts";

// Runs on the server with the owner login, so history credits System, not a person or the AI analyst.
const url = process.env.DATABASE_URL_OWNER;
const file = process.argv[2];
if (!url || !file) {
  console.error("Usage: DATABASE_URL_OWNER=... node import-samples.js data/sample-deals.json");
  process.exit(1);
}
const pipeline = createPipeline({ connectionString: url, poolSize: 1 });
try {
  for (const { name, result } of await importSamples(pipeline, system("sample import"), JSON.parse(await readFile(file, "utf8"))))
    console.log(`${name}: ${result === "skipped" ? "already imported" : result.outcome === "held" ? `held as a possible duplicate of ${result.matchedDealName}` : result.buyBox}`);
} catch (error) {
  console.error(`Import failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
} finally {
  await pipeline.close();
}
