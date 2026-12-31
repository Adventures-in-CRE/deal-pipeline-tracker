import { AGENT, createPipeline, person } from "@deal-pipeline/core";
import { startTestServer, type TestServer } from "@deal-pipeline/core/testing";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT, type CryptoKey } from "jose";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cloudflareAccess } from "../src/access.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const TEAM = "https://team.cloudflareaccess.example", AUD = "web-audience", ORIGIN = "https://pipeline.example.test", KID = "k1";
let server: TestServer, app: ReturnType<typeof createApp>, webRoot: string;
let human: ReturnType<typeof createPipeline>, agent: ReturnType<typeof createPipeline>, owner: string;
let good: CryptoKey, other: CryptoKey;
const logged: string[] = [];

beforeAll(async () => {
  const pair = await generateKeyPair("RS256"), stranger = await generateKeyPair("RS256");
  good = pair.privateKey; other = stranger.privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: "RS256" }] });
  server = await startTestServer();
  const urls = await server.createDatabase();
  owner = urls.owner;
  human = createPipeline({ connectionString: urls.human });
  agent = createPipeline({ connectionString: urls.agent });
  webRoot = await mkdtemp(join(process.cwd(), ".web-"));
  await mkdir(join(webRoot, "assets"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>Deals</title>");
  await writeFile(join(webRoot, "assets", "a.js"), "1");
  app = createApp({ pipeline: human, identify: cloudflareAccess({ teamDomain: TEAM, audience: AUD, keys }), publicOrigin: ORIGIN, webRoot: relative(process.cwd(), webRoot), logError: (m) => logged.push(m) });
});
afterAll(async () => { await Promise.all([human.close(), agent.close()]); await server.stop(); await rm(webRoot, { recursive: true, force: true }); });

type Claims = { email?: string; iss?: string; aud?: string; exp?: string | number; key?: CryptoKey };
const token = ({ email = "alex@example.com", iss = TEAM, aud = AUD, exp = "5m", key = good }: Claims = {}, extra: object = {}) =>
  new SignJWT({ type: "app", ...(email ? { email } : {}), ...extra }).setProtectedHeader({ alg: "RS256", kid: KID }).setIssuedAt(Math.floor(Date.now() / 1000) - 600).setIssuer(iss).setAudience(aud).setExpirationTime(exp).sign(key);
const get = async (path: string, jwt: string | null, headers: Record<string, string> = {}) =>
  app.request(path, { headers: { ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...headers } });
const post = async (path: string, body: unknown, headers: Record<string, string> = {}, jwt?: string) =>
  app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "cf-access-jwt-assertion": jwt ?? (await token()), origin: ORIGIN, "content-type": "application/json", ...headers } });
let n = 1;
const deal = (address = `${n++} Api Way`) => ({
  name: "Api deal", receivedOn: "2026-12-01", source: "Broker email",
  facts: [{ field: "address", street: address, city: "Austin", state: "TX" }, { field: "size_sf", value: 50000 }, { field: "suites", value: 10 }, { field: "leased", value: 0.9 }, { field: "year_built", value: 2000 }, { field: "clear_height_ft", value: 18 }, { field: "price", value: 8000000 }, { field: "cap_rate", value: 0.07 }],
});

describe("sign-in, deny by default", () => {
  const PATHS = ["/", "/pipeline", "/assets/a.js", "/api/me", "/api/monday", "/api/deals", "/api/nothing"];
  test.each(PATHS)("%s needs a token", async (path) => { expect((await get(path, null)).status).toBe(401); });
  test("a plain email header is never trusted", async () => {
    expect((await get("/api/me", null, { "cf-access-authenticated-user-email": "alex@example.com", cookie: `CF_Authorization=${await token()}` })).status).toBe(401);
  });
  test.each<[string, () => Promise<string>]>([
    ["signed by another key", () => token({ key: other })],
    ["from another issuer", () => token({ iss: "https://evil.example" })],
    ["for another application, such as MCP", () => token({ aud: "mcp-audience" })],
    ["expired", () => token({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ["without an email (a service token)", () => token({ email: "" }, { common_name: "svc" })],
    ["that is a team sign-in, not one for this app", () => token({}, { type: "org" })],
    ["with no type", () => token({}, { type: undefined })],
    ["with a type that is not text", () => token({}, { type: ["app"] })],
    ["unsigned", async () => new UnsecuredJWT({ type: "app", email: "alex@example.com" }).setIssuedAt().setIssuer(TEAM).setAudience(AUD).setExpirationTime("5m").encode()],
    ["tampered with", async () => { const [h, , s] = (await token()).split("."); return [h, Buffer.from(JSON.stringify({ type: "app", email: "alex@example.com", iss: TEAM, aud: AUD, iat: 1, exp: 9999999999 })).toString("base64url"), s].join("."); }],
    ["garbage", async () => "x.y.z"],
  ])("a token %s is refused", async (_what, make) => { expect((await get("/api/me", await make())).status).toBe(401); });
  test("a valid token for someone not listed is refused", async () => {
    const res = await get("/api/deals", await token({ email: "stranger@example.test" }));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("Cedar");
  });
  test("both listed people get in", async () => {
    expect(await (await get("/api/me", await token())).json()).toEqual({ email: "alex@example.com", name: "Alex", role: "admin" });
    expect(await (await get("/api/me", await token({ email: "Sam@Example.com" }))).json()).toMatchObject({ role: "member" });
  });
  test("when Cloudflare's keys cannot be fetched, nobody gets in", async () => {
    const down = createApp({ pipeline: human, publicOrigin: ORIGIN, identify: cloudflareAccess({ teamDomain: "https://127.0.0.1:1", audience: AUD }), logError: () => {} });
    expect((await down.request("/api/me", { headers: { "cf-access-jwt-assertion": await token() } })).status).toBe(503);
  });
  test("the health check answers without sign-in and says nothing else", async () => {
    const res = await get("/healthz", null);
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
  });
});

describe("changes from other sites", () => {
  test.each<[string, Record<string, string>]>([
    ["another origin", { origin: "https://evil.example" }], ["a lookalike origin", { origin: `${ORIGIN}.evil.example` }], ["a null origin", { origin: "null" }],
    ["a sibling site", { "sec-fetch-site": "same-site" }], ["a cross-site fetch", { "sec-fetch-site": "cross-site" }], ["a form post", { "content-type": "text/plain" }], ["a url-encoded form", { "content-type": "application/x-www-form-urlencoded" }],
  ])("refused: %s", async (_what, headers) => {
    const before = (await human.searchDeals(person("alex@example.com"))).length;
    expect([403, 415]).toContain((await post("/api/deals", deal(), headers)).status);
    expect(await human.searchDeals(person("alex@example.com"))).toHaveLength(before);
  });
  test("refused with no origin at all", async () => {
    expect((await app.request("/api/deals", { method: "POST", body: "{}", headers: { "cf-access-jwt-assertion": await token(), "content-type": "application/json" } })).status).toBe(403);
  });
  test("cross-site reads get no permission header", async () => {
    expect((await get("/api/me", await token(), { origin: "https://evil.example" })).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("working through the API", () => {
  test("add, request, approve once, and history names the person", async () => {
    const made = (await (await post("/api/deals", deal())).json()) as { dealId: string };
    const r = await agent.requestMove(AGENT, { dealId: made.dealId, target: "LOI", reason: "Passes" });
    const decide = () => post(`/api/requests/${r.id}/decision`, { decision: "approved", seenKeyVersion: r.keyVersion, note: "Go" });
    expect((await decide()).status).toBe(200);
    const again = await decide();
    expect([again.status, await again.json()]).toMatchObject([409, { error: { code: "CONFLICT" } }]);
    const history = (await (await get(`/api/deals/${made.dealId}/history`, await token())).json()) as { action: string; actor: string }[];
    expect(history.find((h) => h.action === "request_approved")?.actor).toBe("Alex");
  });
  test("a body cannot choose the actor, the deal or the approver", async () => {
    const made = (await (await post("/api/deals", deal())).json()) as { dealId: string };
    expect((await post(`/api/deals/${made.dealId}/notes`, { body: "x", actor: "agent" })).status).toBe(400);
    expect((await post(`/api/deals/${made.dealId}/move`, { to: "LOI", approver: "sam@example.com" })).status).toBe(400);
  });
  test("a held duplicate can be opened and settled, and a deadline finished", async () => {
    const jwt = await token();
    await post("/api/deals", deal("77 Twin Rd"));
    const held = (await (await post("/api/deals", { ...deal("77 Twin Road"), name: "Twin" })).json()) as { outcome: string; holdId: string };
    expect(held.outcome).toBe("held");
    expect(await (await get(`/api/duplicates/${held.holdId}`, jwt)).json()).toMatchObject({ name: "Twin", status: "pending", readable: true });
    const settled = (await (await post(`/api/duplicates/${held.holdId}/settle`, { outcome: "kept_existing" })).json()) as { dealId: string };
    const due = (await (await post(`/api/deals/${settled.dealId}/deadlines`, { label: "Offers due", dueOn: "2027-01-05", source: "Broker" })).json()) as { id: string };
    expect((await post(`/api/deadlines/${due.id}/done`, {})).status).toBe(200);
    expect((await post(`/api/deals/${settled.dealId}/name`, { name: "Twin Road" })).status).toBe(200);
    expect(await (await get(`/api/deals/${settled.dealId}`, jwt)).json()).toMatchObject({ name: "Twin Road", deadlines: [{ status: "done" }] });
  });
  test("settling a disagreement keeps the figure's own date, whatever the body says", async () => {
    const made = (await (await post("/api/deals", deal())).json()) as { dealId: string };
    const path = `/api/deals/${made.dealId}`;
    const updated = (await (await post(`${path}/facts`, { source: "Rent roll", sourceDate: "2026-12-05", facts: [{ field: "size_sf", value: 48000, relation: "conflicts" }] })).json()) as { deal: { facts: { size_sf: string }; factValues: { id: string; shown: string }[] } };
    const seenValues = { size_sf: updated.deal.facts.size_sf };
    const id = updated.deal.factValues.find((f) => f.shown === "48,000 SF")!.id;
    expect((await post(`${path}/facts/${id}/keep`, { seenValues, sourceDate: "2026-12-31", source: "Me" })).status).toBe(400);
    const kept = await post(`${path}/facts/${id}/keep`, { seenValues });
    expect(await kept.json()).toMatchObject({ facts: { size_sf: "48,000 SF" }, factValues: expect.arrayContaining([expect.objectContaining({ shown: "48,000 SF", source: "Rent roll", sourceDate: "2026-12-05", active: true })]) });
    expect((await post(`${path}/facts/${id}/keep`, { seenValues })).status).toBe(409);
  });
  test("a stale approval is refused with a reason", async () => {
    const made = (await (await post("/api/deals", deal())).json()) as { dealId: string };
    const r = await agent.requestMove(AGENT, { dealId: made.dealId, target: "LOI", reason: "Passes" });
    await agent.updateFacts(AGENT, { dealId: made.dealId, source: "Broker", sourceDate: "2026-12-02", facts: [{ field: "price", value: 9000000 }] });
    const res = await post(`/api/requests/${r.id}/decision`, { decision: "approved", seenKeyVersion: r.keyVersion });
    expect([res.status, await res.json()]).toMatchObject([409, { error: { code: "STALE", message: expect.stringContaining("$8,000,000 to $9,000,000") } }]);
  });
  test("bad input is a clear refusal, never a crash", async () => {
    logged.length = 0;
    const jwt = await token();
    expect((await get("/api/deals/not-an-id", jwt)).status).toBe(400);
    expect((await get("/api/deals/00000000-0000-4000-8000-000000000000", jwt)).status).toBe(404);
    expect((await get("/api/deals?stage=Nope", jwt)).status).toBe(400);
    expect((await post("/api/deals", [])).status).toBe(400);
    expect((await app.request("/api/deals", { method: "POST", body: "{", headers: { "cf-access-jwt-assertion": jwt, origin: ORIGIN, "content-type": "application/json" } })).status).toBe(400);
    expect((await post("/api/deals", { name: "x".repeat(300 * 1024) })).status).toBe(413);
    expect((await app.request("/api/deals", { method: "DELETE", headers: { "cf-access-jwt-assertion": jwt, origin: ORIGIN, "content-type": "application/json" } })).status).toBe(404);
    expect(logged).toEqual([]);
  });
  test("removing someone from the list locks them out on the next request", async () => {
    const { default: pg } = await import("pg");
    const db = new pg.Client({ connectionString: owner });
    await db.connect();
    const jwt = await token({ email: "sam@example.com" });
    expect((await get("/api/me", jwt)).status).toBe(200);
    await db.query("update app.people set active = false where email = 'sam@example.com'");
    expect((await get("/api/me", jwt)).status).toBe(403);
    await db.end();
  });
});

describe("web files and headers", () => {
  test("app routes serve the page, missing files do not", async () => {
    const jwt = await token();
    for (const path of ["/", "/pipeline", "/deals/abc"]) expect(await (await get(path, jwt)).text()).toContain("<title>Deals</title>");
    expect((await get("/assets/a.js", jwt)).status).toBe(200);
    for (const path of ["/assets/missing.js", "/assets/..%2f..%2fpackage.json", "/assets/%2e%2e/%2e%2e/package.json"]) {
      expect(await (await get(path, jwt)).text()).not.toContain("@deal-pipeline");
    }
  });
  test("every answer carries the security headers", async () => {
    for (const res of [await get("/", await token()), await get("/api/me", null), await get("/api/me", await token())]) {
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("content-security-policy")).not.toContain("unsafe");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

describe("production configuration", () => {
  const ok = { DATABASE_URL: "postgres://app_human@localhost/x", PUBLIC_ORIGIN: ORIGIN, CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
  test("accepts a complete configuration on the loopback address", () => { expect(loadConfig(ok)).toMatchObject({ host: "127.0.0.1", port: 3000 }); });
  test.each(Object.keys(ok))("refuses to start without %s", (name) => { expect(() => loadConfig({ ...ok, [name]: "" })).toThrow(name); });
  test.each([["DEV_SIGN_IN_EMAIL", "a@b.c"], ["DEV_SIGN_IN", ""], ["DATABASE_URL_OWNER", "x"], ["DATABASE_URL_AGENT", "x"], ["PUBLIC_ORIGIN", "http://pipeline.example.test"], ["CF_ACCESS_TEAM_DOMAIN", `${TEAM}/`]])("refuses to start with %s=%s", (name, value) => {
    expect(() => loadConfig({ ...ok, [name]: value })).toThrow("Cannot start");
  });
});
