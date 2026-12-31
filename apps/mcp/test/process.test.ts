import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { startTestServer } from "@deal-pipeline/core/testing";
import { expect, test } from "vitest";
import { loadConfig } from "../src/config.ts";

const LIVE = {
  DATABASE_URL: "postgresql://app_agent:x@db:5432/deal_pipeline", HOST: "0.0.0.0", PORT: "3001", NODE_ENV: "production",
  PUBLIC_ORIGIN: "https://pipeline.example.test", CF_ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com", CF_ACCESS_AUD: "aud",
};

test("starts with the live settings", () => {
  expect(loadConfig(LIVE)).toMatchObject({ port: 3001, accessAudience: "aud", allowedOrigins: [LIVE.PUBLIC_ORIGIN] });
});
test.each<[string, Record<string, string | undefined>]>([
  ["no team domain", { CF_ACCESS_TEAM_DOMAIN: "" }],
  ["no audience", { CF_ACCESS_AUD: undefined }],
  ["no public address", { PUBLIC_ORIGIN: undefined }],
  ["a public address without https", { PUBLIC_ORIGIN: "http://pipeline.example.test" }],
  ["no database", { DATABASE_URL: undefined }],
  ["the people's database login", { DATABASE_URL: "postgresql://app_human:hunter2@db:5432/deal_pipeline" }],
  ["the owner's login as well", { DATABASE_URL_OWNER: "postgresql://owner:hunter2@db:5432/deal_pipeline" }],
  ["a team domain without https", { CF_ACCESS_TEAM_DOMAIN: "http://team.cloudflareaccess.com" }],
  ["a test sign-in setting", { TEST_SIGN_IN: "0" }],
  ["a wildcard origin", { ALLOWED_ORIGINS: "*" }],
])("refuses to start with %s", (_what, change) => {
  let message = "";
  try { loadConfig({ ...LIVE, ...change }); } catch (error) { message = (error as Error).message; }
  expect(message).toMatch(/^Cannot start/);
  expect(message).not.toContain("hunter2");
});

test("runs as its own process with only the agent's login", async () => {
  const postgres = await startTestServer();
  const urls = await postgres.createDatabase();
  const port = await new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); }); });
  const child = spawn(process.execPath, ["src/server.ts"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...LIVE, DATABASE_URL: urls.agent, HOST: "127.0.0.1", PORT: String(port), PUBLIC_ORIGIN: `https://localhost:${port}`, CF_ACCESS_TEAM_DOMAIN: "https://127.0.0.1:1" },
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d)); child.stderr.on("data", (d) => (output += d));
  try {
    await expect.poll(() => output, { timeout: 15_000 }).toContain("listening");
    const url = `http://localhost:${port}`;
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true });
    const list = (headers: Record<string, string>) => fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect((await list({})).status).toBe(401);
    expect((await list({ "cf-access-jwt-assertion": "x.y.z" })).status).toBe(401);
    expect((await list({ authorization: "Bearer test-agent" })).status).toBe(401);
    expect(output).not.toContain(new URL(urls.agent).password);
  } finally {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
    await postgres.stop();
  }
});
