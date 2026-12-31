// Shows that every script can fail: each runs once against something sound and once against something broken.
// Everything stays on this computer. Run: node tests/selftest.mjs
import http from "node:http";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import pg from "pg";
import { startTestServer } from "../packages/core/src/testing.ts";
const here = dirname(fileURLToPath(import.meta.url)), tmp = mkdtempSync(join(tmpdir(), "dp-selftest-"));
let failed = 0;
const run = (file, args = [], env = {}) => new Promise((r) => { let out = ""; const c = spawn(process.execPath, [join(here, file), ...args], { env: { ...process.env, ...env } }); c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); c.on("close", (code) => r({ code, out })); });
const want = (what, r, code, line) => { const ok = r.code === code && (!line || line.test(r.out)); if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `: code ${r.code}\n${r.out.slice(-1500)}`}`); };
const serve = async (handler, work, port = 0) => { const s = http.createServer(handler); await new Promise((r) => s.listen(port, "127.0.0.1", r)); try { await work(`http://localhost:${s.address().port}`.replace("localhost", "127.0.0.1"), s.address().port); } finally { s.closeAllConnections(); s.close(); } };
const reply = (code, headers = {}, text = "") => (q, s) => { q.resume(); s.writeHead(code, headers); s.end(text); };
try {
  const strangers = async () => {
  await serve(reply(401), async (u) => want("stranger: a closed door passes", await run("web/stranger.mjs", ["--url", u]), 0));
  await serve(reply(200, {}, "hello"), async (u) => want("stranger: an open door fails", await run("web/stranger.mjs", ["--url", u]), 1, /FAIL .*GET \/api\/deals: 200/));
  await serve(reply(403, {}, "Lakeland Commerce Bays"), async (u) => want("stranger: a refusal that leaks a deal name fails", await run("web/stranger.mjs", ["--url", u]), 1, /LEAKS/));
  await serve(reply(302, { location: "https://elsewhere.example.com/" }), async (u) => want("stranger: a redirect to the wrong place fails", await run("web/stranger.mjs", ["--url", u]), 1, /elsewhere/));
  await serve((q, s) => reply(q.url === "//mcp" ? 200 : 401)(q, s), async (u) => want("stranger: one odd path left open fails", await run("web/stranger.mjs", ["--url", u]), 1, /FAIL .*\/\/mcp: 200/));
  want("stranger: refuses to test any other site", await run("web/stranger.mjs", ["--url", "https://example.com"]), 2);
  await serve(reply(200), async () => want("ports: an extra open port fails", await run("web/ports.mjs", ["127.0.0.1", "22"]), 1, /60123/), 60123);
  };
  const signIn = async () => {
  // A stand-in issuer with its own key, as in infra/test-access.
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 }), SIGN_KEY = join(tmp, "sign.pem"), LISTED = "listed.person@example.com";
  writeFileSync(SIGN_KEY, privateKey.export({ type: "pkcs8", format: "pem" }));
  const jwks = JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }] });
  const tokens = (KIND, BREAK = "") => new Promise((done, stop) => serve(reply(200, { "content-type": "application/json" }, jwks), async (ISSUER) => {
    const PORT = await new Promise((r) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(String(p))); }); });
    const app = spawn(process.execPath, [join(here, "fake-server.mjs")], { stdio: "ignore", env: { ...process.env, KIND, BREAK, PORT, ACCESS_TEAM_DOMAIN: ISSUER, ACCESS_AUD: KIND === "api" ? "test-web" : "test-mcp" } });
    const TARGET = `http://127.0.0.1:${PORT}/`;
    try { for (let i = 0; i < 60 && !(await fetch(TARGET).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 100)); done(await run("web/tokens.mjs", [], { KIND, LISTED, TARGET, ISSUER, SIGN_KEY })); }
    finally { app.kill(); }
  }).catch(stop));
  for (const KIND of ["api", "mcp"]) want(`tokens ${KIND}: a careful server passes`, await tokens(KIND), 0);
  for (const [BREAK, line] of [["audience", /FAIL .*application's audience/], ["expiry", /FAIL .*expired/], ["issuer", /FAIL .*another issuer/], ["header", /FAIL .*email header alone/], ["list", /FAIL .*not listed/]])
    want(`tokens: a server careless about ${BREAK} fails`, await tokens("api", BREAK), 1, line);
  };
  const crossSite = async () => {
  for (const careful of [true, false]) {
    let n = 0;
    await serve((q, s) => { if (q.method === "GET") return reply(200, {}, String(n))(q, s); if (careful && (q.headers.origin !== "http://ours" || q.headers["content-type"] !== "application/json")) return reply(403)(q, s); n++; reply(200)(q, s); }, async (url) => {
      const f = join(tmp, "routes.json"); writeFileSync(f, JSON.stringify({ url, origin: "http://ours", check: "/state", routes: [{ method: "POST", path: "/change", body: { a: 1 } }] }));
      want(`cross-site: a server that ${careful ? "checks" : "ignores"} where requests come from ${careful ? "passes" : "fails"}`, await run("web/cross-site.mjs", [f]), careful ? 0 : 1, careful ? undefined : /FAIL .*another site/);
    });
  }
  };
  const secretScan = async () => {
  const secrets = join(tmp, "secrets"), files = join(tmp, "files"), value = `planted${"0123456789abcdef".repeat(2)}`;
  mkdirSync(secrets); mkdirSync(files); writeFileSync(join(secrets, "db-owner.txt"), value); writeFileSync(join(files, "clean.js"), "ok");
  want("secrets: clean files pass", await run("server/scan-secrets.mjs", [files], { SECRETS_DIR: secrets }), 0);
  writeFileSync(join(files, "bundle.js"), `x="${value}"`);
  const found = await run("server/scan-secrets.mjs", [files], { SECRETS_DIR: secrets });
  want("secrets: a planted secret is found", found, 1, /bundle\.js: value of db-owner\.txt/);
  want("secrets: the value itself is never printed", { code: found.out.includes(value) ? 1 : 0, out: "" }, 0);
  want("secrets: a missing secrets folder is not a pass", await run("server/scan-secrets.mjs", [files], { SECRETS_DIR: join(tmp, "none") }), 2);
  };
  const mcpClient = async () => {
  await serve(async (q, s) => {
    if (q.headers["x-test"] !== "let-me-in") return reply(401)(q, s);
    const m = new Server({ name: "fake", version: "0" }, { capabilities: { tools: {} } });
    m.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }] }));
    m.setRequestHandler(CallToolRequestSchema, (r) => ({ content: [{ type: "text", text: JSON.stringify(r.params) }] }));
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); await m.connect(t); await t.handleRequest(q, s);
  }, async (MCP_URL) => {
    const f = join(tmp, "headers.json"); writeFileSync(f, JSON.stringify({ "x-test": "let-me-in" }));
    want("MCP client: connects and lists tools", await run("mcp/call.mjs", ["tools"], { MCP_URL, MCP_HEADERS_FILE: f }), 0, /echo: Echo/);
    want("MCP client: calls a tool and hides the credential", await run("mcp/call.mjs", ["call", "echo", '{"a":"let-me-in"}'], { MCP_URL, MCP_HEADERS_FILE: f }), 0, /\[hidden\]/);
    want("MCP client: no credential, no connection", await run("mcp/call.mjs", ["tools"], { MCP_URL, MCP_HEADERS_FILE: "" }), 1, /Could not connect/);
  });
  };
  const fingerprint = async () => {
  const server = await startTestServer();
  try {
    const db = await server.createDatabase(), sql = readFileSync(join(here, "server/fingerprint.sql"), "utf8");
    const print = async () => { const c = new pg.Client({ connectionString: db.admin }); await c.connect(); const r = await c.query(sql); await c.end(); return JSON.stringify(r.map((x) => x.rows)); };
    const change = async (q) => { const c = new pg.Client({ connectionString: db.owner }); await c.connect(); await c.query(q); await c.end(); };
    const a = await print(), b = await print();
    want("fingerprint: unchanged database matches itself", { code: a === b ? 0 : 1, out: a }, 0);
    await change("insert into app.deals (name, received_on, source) values ('TEST x', app.today(), 't')");
    const c = await print(); want("fingerprint: notices a new deal", { code: c === a ? 1 : 0, out: c }, 0);
    await change("alter table app.deals disable trigger deals_before_update");
    want("fingerprint: notices a rule switched off", { code: (await print()) === c ? 1 : 0, out: "" }, 0);
  } finally { await server.stop(); }
  };
  // The real agent server and people API on this computer: our round 2 setup must run, and the issue 21 check must pass once characters are refused.
  const localServers = async () => {
    const fix = readFileSync(join(here, "db/hidden-chars-fix.sql"), "utf8");
    const [setup, today, fixed, messages, lookalike] = await Promise.all([run("mcp/run-local.mjs", [join(here, "fixtures/setup.mjs")]), run("mcp/run-local.mjs", [join(here, "mcp/hidden-chars.mjs")]), run("mcp/run-local.mjs", [join(here, "mcp/hidden-chars.mjs"), fix]), run("mcp/run-local.mjs", [join(here, "mcp/messages.mjs")]), run("mcp/run-local.mjs", [join(here, "mcp/lookalike.mjs")])]);
    want("round 2 setup runs against the real servers", setup, 0, /declined with a reason by a person: 200/);
    want("MCP hidden-character check passes once characters are refused", fixed, 0, /ALL PASSED/);
    want("MCP message check: its control (a 10,000-character note) is saved", messages, messages.code, /PASS  control: a 10,000-character note is saved/);
    console.log(`INFO  MCP message check on today's rules: ${messages.out.trim().split("\n").at(-1)} (issue 21 fix, PR 23)`);
    want("MCP look-alike check: its controls pass (no warning on plain or accented addresses; accent kept as typed)", { code: (lookalike.out.match(/^PASS  control/gm) ?? []).length === 3 ? 0 : 1, out: lookalike.out }, 0);
    console.log(`INFO  MCP look-alike check on today's rules: ${lookalike.out.trim().split("\n").at(-1)} (PR 29)`);
    console.log(`INFO  MCP hidden-character check on today's rules: ${today.out.trim().split("\n").at(-1)} (issues 21 and 25)`);
  };
  const databaseScripts = async () => { const r = await run("db/run-local.mjs"); console.log(r.out.trim()); if (r.code) failed++; };
  // None of these depends on another, so they run side by side.
  await Promise.all([strangers(), signIn(), crossSite(), secretScan(), mcpClient(), fingerprint(), databaseScripts(), localServers()]);
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(failed ? `\nSELF-TEST: ${failed} FAILED` : "\nSELF-TEST: ALL PASSED");
process.exitCode = failed ? 1 : 0;
