import { AGENT, createPipeline, importSamples, person, system } from "@deal-pipeline/core";
import { startTestServer } from "@deal-pipeline/core/testing";
import { serve } from "@hono/node-server";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";

/*
 * Local development only: a throwaway Postgres, the sample deals, and a sign-in that trusts DEV_SIGN_IN_EMAIL.
 * This file is left out of the production build, server.ts never imports it, and it listens on this computer alone.
 */
const email = process.env.DEV_SIGN_IN_EMAIL;
if (process.env.NODE_ENV === "production" || !email) {
  console.error("Development only. Set DEV_SIGN_IN_EMAIL to a listed email, and never NODE_ENV=production.");
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
const database = await startTestServer();
const urls = await database.createDatabase();
const agent = createPipeline({ connectionString: urls.agent, poolSize: 2 });
const pipeline = createPipeline({ connectionString: urls.human });
const loader = createPipeline({ connectionString: urls.owner, poolSize: 1 });
await importSamples(loader, system("sample import"), JSON.parse(await readFile(new URL("../../../data/sample-deals.json", import.meta.url), "utf8")));
await loader.close();

if (process.argv.includes("--demo")) {
  // A few steps the AI analyst might take, so every screen has something on it.
  const id = async (name: string) => (await agent.searchDeals(AGENT, { text: name })).find((d) => d.name === name)!.id;
  const harbor = await id("Harbor Point Small Bay"), stone = await id("Stone Ridge Commerce Park"), magnolia = await id("Magnolia Commerce Center");
  for (const dealId of [harbor, stone, magnolia]) await agent.moveDeal(AGENT, { dealId, to: "Screening" });
  await agent.moveDeal(AGENT, { dealId: harbor, to: "Underwriting" });
  await agent.addQuestion(AGENT, { dealId: harbor, question: "Does the 6.0% cap rate use in-place or budgeted property taxes?" });
  await agent.requestMove(AGENT, { dealId: harbor, target: "LOI", reason: "Passes every buy box check. Cap rate is exactly at the 6.0% minimum, so taxes matter. Roof was replaced in 2021." });
  await agent.requestMove(AGENT, { dealId: stone, target: "LOI", reason: "Passes every check with 22 suites and 94% leased." });
  await agent.updateFacts(AGENT, { dealId: stone, source: "Broker call", sourceDate: "2026-12-30", facts: [{ field: "price", value: 13400000 }] });
  await agent.requestMove(AGENT, { dealId: await id("Kessler Industrial Court"), target: "Passed", reason: "Columbus, Ohio is outside the buy box markets." });
  await pipeline.moveDeal(person(email), { dealId: magnolia, to: "LOI", note: "Fully leased and the seller wants a quick close." });
}

const publicOrigin = process.env.PUBLIC_ORIGIN ?? `http://localhost:${port}`;
const app = createApp({
  pipeline, publicOrigin, identify: async () => email,
  webRoot: relative(process.cwd(), fileURLToPath(new URL("../../web/dist", import.meta.url))),
});
serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => console.log(`Development server for ${email} at ${publicOrigin}`));
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => void Promise.all([agent.close(), pipeline.close()]).then(() => database.stop()).then(() => process.exit(0)));
