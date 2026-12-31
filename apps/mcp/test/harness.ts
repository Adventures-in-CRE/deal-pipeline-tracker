import { createPipeline } from "@deal-pipeline/core";
import { startTestServer } from "@deal-pipeline/core/testing";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { cloudflareAccess } from "../src/access.ts";
import { createHttpServer } from "../src/http.ts";

export const AUD = "mcp-audience", PEOPLE_AUD = "people-audience", ORIGIN = "https://pipeline.example.test";
export const ALEX_EMAIL = "alex@example.com";

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

export interface Claims { email?: string | null; service?: string; iss?: string; aud?: string; exp?: number; nbf?: number; type?: string; key?: CryptoKey; kid?: string }

/** The real server over HTTP, a real Postgres, and a stand-in for Cloudflare's key address. */
export async function start() {
  const postgres = await startTestServer();
  const urls = await postgres.createDatabase();
  const human = createPipeline({ connectionString: urls.human });
  const agent = createPipeline({ connectionString: urls.agent, poolSize: 3 });

  const published: object[] = [];
  let keysDown = false;
  const newKey = async (kid: string, publish = true): Promise<CryptoKey> => {
    const pair = await generateKeyPair("RS256");
    if (publish) published.push({ ...(await exportJWK(pair.publicKey)), kid, alg: "RS256", use: "sig" });
    return pair.privateKey;
  };
  const key = await newKey("k1");
  const cloudflare = createServer((req, res) => {
    if (keysDown || req.url !== "/cdn-cgi/access/certs") return void res.writeHead(500).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: published }));
  });
  const team = `http://127.0.0.1:${await listen(cloudflare)}`;

  const logs: Record<string, unknown>[] = [];
  const launch = async (pipeline = agent) => {
    const app = createHttpServer({ pipeline, verify: cloudflareAccess({ teamDomain: team, audience: AUD }), publicOrigin: ORIGIN, allowedOrigins: [ORIGIN], log: (entry) => logs.push(entry) });
    return { app, port: await listen(app.server) };
  };
  const { app, port } = await launch();

  const token = (c: Claims = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const email = c.email === undefined && !c.service ? ALEX_EMAIL : c.email;
    const jwt = new SignJWT({ type: c.type ?? "app", ...(email ? { email, sub: "person-1" } : {}), ...(c.service ? { common_name: c.service, sub: "" } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: c.kid ?? "k1" }).setIssuedAt(now - 600).setIssuer(c.iss ?? team).setAudience(c.aud ?? AUD).setExpirationTime(c.exp ?? now + 300);
    if (c.nbf) jwt.setNotBefore(c.nbf);
    return jwt.sign(c.key ?? key);
  };

  /** A plain HTTP call. node:http, because fetch will not let a caller set Host. */
  const raw = (o: { method?: string; path?: string; headers?: Record<string, string>; body?: string | undefined; port?: number }) =>
    new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: o.port ?? port, path: o.path ?? "/mcp", method: o.method ?? "POST", headers: { host: new URL(ORIGIN).host, "content-type": "application/json", accept: "application/json, text/event-stream", ...o.headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (d: string) => (text += d)).on("end", () => resolve({ status: res.statusCode!, text, headers: res.headers }));
      });
      req.on("error", reject);
      req.end(o.body);
    });

  /** A real MCP client. Cloudflare's edge is played by adding the assertion and the public Host. */
  const connect = async (options: { jwt?: () => string | Promise<string>; modern?: boolean; name?: string } = {}) => {
    const jwt = options.jwt ?? (() => token());
    const client = new Client({ name: options.name ?? "test-agent", version: "1.0.0" }, options.modern ? { versionNegotiation: { mode: "auto" } } : {});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: async (_url, init) => {
        const headers = Object.fromEntries(new Headers(init?.headers));
        const body = init?.body as string | undefined;
        const res = await raw({ method: init?.method ?? "GET", headers: { ...headers, "cf-access-jwt-assertion": await jwt() }, body });
        return new Response([202, 204].includes(res.status) ? null : res.text, { status: res.status, headers: { "content-type": String(res.headers["content-type"] ?? "application/json") } });
      },
    }));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const texts = (result.content as { type: string; text: string }[]).map((c) => c.text);
      const json = texts[1] ? JSON.parse(texts[1].slice(texts[1].indexOf("\n"))) as { warnings?: string[]; data?: any; error?: { code: string; message: string; matchingDealId?: string } } : {};
      return { isError: result.isError === true, summary: texts[0] ?? "", raw: texts, ...json };
    };
    return { client, call, close: () => client.close() };
  };

  return {
    urls, human, agent, logs, port, token, newKey, raw, connect, launch, setKeysDown: (down: boolean) => { keysDown = down; },
    stop: async () => {
      await app.close();
      await Promise.all([human.close(), agent.close(), new Promise((resolve) => { cloudflare.close(resolve); cloudflare.closeAllConnections(); })]);
      await postgres.stop();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof start>>;

let street = 100;
/** Passes every buy box check unless a fact is overridden. null leaves the fact out. */
export function goodDeal(name: string, overrides: Record<string, number | string | null> = {}, extra: Record<string, unknown> = {}) {
  const facts = { size_sf: 50000, suites: 10, leased: "90%", year_built: 2000, clear_height_ft: 18, price: 8000000, cap_rate: "7%", ...overrides };
  return {
    name, receivedOn: "2026-12-01", source: "Broker email",
    facts: [{ field: "address", street: `${street++} Agent Way`, city: "Austin", state: "TX" }, ...Object.entries(facts).filter(([, v]) => v !== null).map(([field, value]) => ({ field, value }))],
    ...extra,
  };
}
