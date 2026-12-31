import { connect } from "node:net";
import { UnsecuredJWT, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { MAX_BODY_BYTES } from "../src/http.ts";
import { AUD, goodDeal, ORIGIN, PEOPLE_AUD, ALEX_EMAIL, start, type Harness } from "./harness.ts";

let h: Harness;
beforeAll(async () => { h = await start(); });
afterAll(() => h.stop());
beforeEach(() => { h.logs.length = 0; });

const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const post = (jwt: string | null, headers: Record<string, string> = {}, body = LIST) => h.raw({ body, headers: { ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...headers } });
const past = () => Math.floor(Date.now() / 1000) - 60;
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;

describe("who gets in", () => {
  test("a person's OAuth sign-in and a service token both work", async () => {
    expect((await post(await h.token())).status).toBe(200);
    expect((await post(await h.token({ service: "client-id.access" }))).status).toBe(200);
  });

  test.each<[string, () => Promise<string | null>]>([
    ["missing", async () => null],
    ["garbage", async () => "x.y.z"],
    ["signed by another key", async () => h.token({ key: await h.newKey("k1", false) })],
    ["signed by an unknown key", async () => h.token({ key: await h.newKey("nobody", false), kid: "nobody" })],
    ["from another issuer", () => h.token({ iss: "https://evil.cloudflareaccess.com" })],
    ["for the people application", () => h.token({ aud: PEOPLE_AUD })],
    ["expired", () => h.token({ exp: past() })],
    ["an expired service token", () => h.token({ service: "client-id.access", exp: past() })],
    ["not valid yet", () => h.token({ nbf: Math.floor(Date.now() / 1000) + 600 })],
    ["not an application token", () => h.token({ type: "org" })],
    ["without a person or a service token", () => h.token({ email: null })],
    ["unsigned", async () => new UnsecuredJWT(claims(await h.token())).encode()],
    ["signed with a shared secret", async () => new SignJWT(claims(await h.token())).setProtectedHeader({ alg: "HS256", kid: "k1" }).sign(new TextEncoder().encode("k".repeat(32)))],
    ["altered after signing", async () => { const jwt = await h.token({ aud: PEOPLE_AUD }), [head, , sig] = jwt.split("."); return [head, Buffer.from(JSON.stringify({ ...claims(jwt), aud: AUD })).toString("base64url"), sig].join("."); }],
  ])("a token that is %s is refused", async (_what, make) => {
    const jwt = await make();
    const res = await post(jwt);
    expect(res.status).toBe(401);
    expect(res.text).not.toContain("find_deals");
    expect(res.headers["www-authenticate"]).toBeUndefined();
    expect(h.logs).toMatchObject([{ event: "refused", status: 401 }]);
    if (jwt) expect(JSON.stringify(h.logs)).not.toContain(jwt);
  });

  test("other headers and cookies are never taken as sign-in", async () => {
    const jwt = await h.token();
    expect((await post(null, { "cf-access-authenticated-user-email": ALEX_EMAIL, cookie: `CF_Authorization=${jwt}`, authorization: `Bearer ${jwt}` })).status).toBe(401);
  });

  test("a client already connected is refused as soon as its token expires", async () => {
    let jwt = await h.token();
    const c = await h.connect({ jwt: () => jwt });
    expect((await c.call("find_deals")).isError).toBe(false);
    jwt = await h.token({ exp: past() });
    await expect(c.call("find_deals")).rejects.toThrow();
    await c.close();
  });

  test("when signing keys cannot be fetched, nobody gets in", async () => {
    const { app, port } = await h.launch();
    h.setKeysDown(true);
    try {
      expect((await h.raw({ port, body: LIST, headers: { "cf-access-jwt-assertion": await h.token() } })).status).toBe(503);
    } finally { h.setKeysDown(false); await app.close(); }
  });

  test("a key Cloudflare adds later is picked up", async () => {
    const { app, port } = await h.launch();
    const key = await h.newKey("k2");
    expect((await h.raw({ port, body: LIST, headers: { "cf-access-jwt-assertion": await h.token({ key, kid: "k2" }) } })).status).toBe(200);
    await app.close();
  });
});

describe("request checks", () => {
  test("wrong Host and foreign Origin are refused, even with a good token", async () => {
    const jwt = await h.token();
    expect((await post(jwt, { host: "evil.example" })).status).toBe(403);
    expect((await post(jwt, { host: `127.0.0.1:${h.port}` })).status).toBe(403);
    for (const origin of ["https://evil.example", "null", `${ORIGIN}.evil.example`, "http://pipeline.example.test"]) expect((await post(jwt, { origin })).status).toBe(403);
    expect((await post(jwt, { origin: ORIGIN })).status).toBe(200);
  });

  test("a request that is too large is refused, with or without a stated length", async () => {
    const jwt = await h.token(), body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x", params: { pad: "a".repeat(MAX_BODY_BYTES) } });
    expect((await post(jwt, { "content-length": String(Buffer.byteLength(body)) }, body)).status).toBe(413);
    expect((await post(jwt, { "transfer-encoding": "chunked" }, body)).status).toBe(413);
    expect((await post(null, {}, body)).status).toBe(401);
  });

  test("a refused client always gets the answer, even while still sending", async () => {
    const jwt = await h.token(), body = "a".repeat(2_000_000);
    const send = (headers: Record<string, string>) => Promise.all(Array.from({ length: 20 }, async () => (await h.raw({ body, headers })).status));
    expect(new Set(await send({ "cf-access-jwt-assertion": jwt, "transfer-encoding": "chunked" }))).toEqual(new Set([413]));
    expect(new Set(await send({ "cf-access-jwt-assertion": jwt, "content-length": String(body.length) }))).toEqual(new Set([413]));
    expect(new Set(await send({ "transfer-encoding": "chunked" }))).toEqual(new Set([401]));
  });

  test.each([["stalls", 0], ["never stops sending", 64 * 1024]])("a refused client that %s is cut off", async (_what, size) => {
    const socket = connect(h.port, "127.0.0.1");
    let answer = "", sent = 0;
    const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    socket.on("data", (d) => (answer += d)).on("error", () => {});
    socket.write(`POST /mcp HTTP/1.1\r\nHost: ${new URL(ORIGIN).host}\r\nContent-Length: 1000000000\r\n\r\n`);
    const sending = size ? setInterval(() => { if (socket.writable && socket.writableLength < 1e6) { socket.write(Buffer.alloc(size)); sent += size; } }, 1) : undefined;
    const started = Date.now();
    await closed;
    clearInterval(sending);
    expect(answer).toMatch(/^HTTP\/1\.1 401 /);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(sent).toBeLessThan(20_000_000);
  });

  test("batches, broken JSON and other methods are refused", async () => {
    const jwt = await h.token();
    expect((await post(jwt, {}, `[${LIST},${LIST}]`)).status).toBe(400);
    expect((await post(jwt, {}, "{")).status).toBe(400);
    for (const method of ["GET", "DELETE", "PUT"]) {
      expect((await h.raw({ method, headers: { "cf-access-jwt-assertion": jwt } })).status).toBe(405);
      expect((await h.raw({ method })).status).toBe(401);
    }
  });

  test("the largest valid deal still fits", async () => {
    const c = await h.connect();
    const r = await c.call("add_deal", goodDeal("Large", {}, { notes: "é".repeat(10000) }));
    expect(r.isError).toBe(false);
    await c.close();
  });

  test("the health check reveals nothing, and nothing else is served", async () => {
    const health = await h.raw({ method: "GET", path: "/healthz", headers: { host: "127.0.0.1" } });
    expect([health.status, health.text]).toEqual([200, '{"ok":true}']);
    const jwt = await h.token();
    for (const path of ["/", "/mcp/", "/MCP", "//mcp", "/mcp/x", "/api/deals", "/.well-known/oauth-protected-resource"]) expect((await h.raw({ path, body: LIST, headers: { "cf-access-jwt-assertion": jwt } })).status).toBe(404);
  });

  test("the health check fails when the database is gone, still revealing nothing", async () => {
    const { app, port } = await h.launch({ ...h.agent, ping: async () => { throw new Error("password=secret"); } });
    const res = await h.raw({ port, method: "GET", path: "/healthz" });
    expect([res.status, res.text]).toEqual([503, '{"ok":false}']);
    await app.close();
  });
});
