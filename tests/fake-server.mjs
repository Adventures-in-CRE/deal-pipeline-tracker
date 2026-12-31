// A tiny stand-in for the product, used only by selftest.mjs. BREAK names the mistake it makes.
import http from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
const { BREAK = "", PORT, ACCESS_TEAM_DOMAIN: iss, ACCESS_AUD: audience, KIND } = process.env;
const keys = createRemoteJWKSet(new URL(`${iss}/cdn-cgi/access/certs`));
http.createServer(async (q, s) => {
  const end = (code) => { q.resume(); s.writeHead(code, { "content-type": "application/json" }); s.end("{}"); };
  try {
    if (BREAK === "header" && q.headers["cf-access-authenticated-user-email"]) return end(200);
    if (KIND === "mcp" && q.headers.origin) return end(403);
    const token = q.headers["cf-access-jwt-assertion"] ?? "";
    const { payload: p } = await jwtVerify(token, keys, { algorithms: ["RS256"], requiredClaims: ["exp"], ...(BREAK === "issuer" ? {} : { issuer: iss }), ...(BREAK === "audience" ? {} : { audience }), ...(BREAK === "expiry" ? { clockTolerance: 1e9 } : {}) });
    if (p.type !== "app") return end(401);
    if (KIND === "mcp") return end(p.email || p.common_name ? 200 : 401);
    return end(BREAK === "list" ? (p.email ? 200 : 403) : p.email?.toLowerCase() === "listed.person@example.com" ? 200 : 403);
  } catch { end(401); }
}).listen(Number(PORT), "127.0.0.1");
