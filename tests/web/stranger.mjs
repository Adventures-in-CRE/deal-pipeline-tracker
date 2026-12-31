// S1, part of S2: everything a stranger can ask for. One request at a time, no load.
//   node web/stranger.mjs [--url https://pipeline.example.com] [--routes file-with-one-path-per-line]
// Forged identities use a made-up address: no real person's address is sent anywhere.
import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const base = new URL(arg("url", "https://pipeline.example.com"));
const local = ["localhost", "127.0.0.1"].includes(base.hostname);
if (!local && base.hostname !== "pipeline.example.com") { console.error("Only our own address may be tested."); process.exit(2); }
const SIGN_IN = "your-team.cloudflareaccess.com";
const samples = JSON.parse(readFileSync(fileURLToPath(new URL("../../data/sample-deals.json", import.meta.url)), "utf8")).deals;
const LEAKS = [...samples.map((d) => d["Deal Name"]), ...samples.map((d) => d.Address), "TEST-HA", "TEST-AS", "TEST-2P", "TEST-AG", "postgres", "app_human", "app_agent", "node_modules", "\"stage\"", "Underwriting", "protocolVersion", "    at "];

// Raw requests, so that odd paths are sent exactly as written.
const send = (method, path, headers = {}, body) => new Promise((resolve) => {
  const req = (base.protocol === "https:" ? https : http).request({ hostname: base.hostname, port: base.port || undefined, method, path, headers, timeout: 15000 }, (res) => {
    let text = ""; res.setEncoding("utf8");
    res.on("data", (c) => { if (text.length < 200000) text += c; });
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on("timeout", () => req.destroy(new Error("timed out")));
  req.on("error", (e) => resolve({ error: e.message }));
  req.end(body);
});
let failed = 0, passed = 0;
async function refuse(label, method, path, headers, body) {
  const r = await send(method, path, headers, body);
  const seen = `${JSON.stringify(r.headers ?? {})}\n${r.text ?? ""}`;
  const leak = LEAKS.filter((l) => seen.includes(l));
  let where = "", signIn = false;
  if (r.status >= 300 && r.status < 400) { try { where = new URL(r.headers.location, base).hostname; signIn = where === SIGN_IN; } catch { where = "bad redirect"; } }
  // 400, 404 and 405 are refusals too, but they are listed so a person can look at them.
  const ok = !r.error && !leak.length && (signIn || [400, 401, 403, 404, 405].includes(r.status));
  if (ok) passed++; else failed++;
  if (!ok || process.argv.includes("-v") || [400, 404, 405].includes(r.status))
    console.log(`${ok ? "PASS" : "FAIL"}  ${label} ${method} ${path}: ${r.error ?? r.status}${where ? ` to ${where}` : ""}${leak.length ? ` LEAKS ${leak.length} marker(s), first: ${leak[0]}` : ""}`);
  await new Promise((d) => setTimeout(d, local ? 0 : 150));
}
const extra = arg("routes") ? readFileSync(arg("routes"), "utf8").split(/\r?\n/).filter(Boolean) : [];
const paths = [...new Set(["/", "/index.html", "/monday", "/deals", "/deals/1", "/history", "/requests", "/duplicates", "/login", "/logout", "/test-sign-in", "/api", "/api/", "/api/me", "/api/deals",
  "/api/deals/00000000-0000-0000-0000-000000000000", "/api/history", "/api/monday", "/api/requests", "/api/session", "/api/test-sign-in", "/healthz", "/health", "/metrics", "/status", "/debug", "/version",
  "/mcp", "/mcp/", "/mcp/x", "/MCP", "/%6dcp", "//mcp", "/x/../mcp", "/mcp/../api/deals", "/mcp/..%2fapi/deals", "/mcp;/api/deals", "/mcp%2f..%2fapi", "/mcp?x=/api/deals", "/API/deals", "/api//deals", "/./api/deals", "/%61pi/deals",
  "/assets/", "/assets/index.js", "/assets/index.js.map", "/favicon.ico", "/robots.txt", "/manifest.webmanifest", "/sw.js", "/.env", "/.git/config", "/.git/HEAD", "/package.json", "/pnpm-lock.yaml", "/data/sample-deals.json",
  "/backup.sql", "/dump.sql.gz", "/deal_pipeline.dump", "/docs/SPEC.md", "/server.js", "/dist/server.js", "/.well-known/security.txt", ...extra])];
for (const p of paths) await refuse("no credential", "GET", p);
for (const p of ["/", "/mcp", "/api/deals", ...extra]) for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])
  await refuse("no credential", m, p, m === "POST" ? { "content-type": "application/json" } : {}, m === "POST" ? "{}" : undefined);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const claims = { email: "listed.person@example.com", iss: `https://${SIGN_IN}`, type: "app", exp: Math.floor(Date.now() / 1000) + 3600 };
const unsigned = `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.`;
const fake = `${b64({ alg: "RS256", kid: "x" })}.${b64(claims)}.${Buffer.alloc(256, 7).toString("base64url")}`;
const forged = { "email header": { "Cf-Access-Authenticated-User-Email": claims.email }, "unsigned token": { "Cf-Access-Jwt-Assertion": unsigned }, "made-up signature": { "Cf-Access-Jwt-Assertion": fake },
  "sign-in cookie": { cookie: `CF_Authorization=${fake}` }, "bearer token": { authorization: `Bearer ${fake}` }, "service token": { "CF-Access-Client-Id": "x.access", "CF-Access-Client-Secret": "x" },
  "forwarded headers": { "X-Forwarded-For": "127.0.0.1", "X-Forwarded-User": claims.email, "X-Real-IP": "127.0.0.1", "X-Original-URL": "/api/deals", "X-Forwarded-Host": "localhost" } };
for (const [k, h] of Object.entries(forged)) for (const p of ["/", "/api/deals", "/mcp"]) await refuse(`forged ${k}`, "GET", p, h);
const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } });
const MCP = { "content-type": "application/json", accept: "application/json, text/event-stream" };
await refuse("MCP hello", "POST", "/mcp", MCP, init);
await refuse("MCP hello, made-up session", "POST", "/mcp", { ...MCP, "mcp-session-id": "00000000-0000-0000-0000-000000000000" }, init);
console.log(`${passed} refused, ${failed} not`);
console.log(failed ? "FAILED" : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
