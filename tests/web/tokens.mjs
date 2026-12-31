// S2, S4: does OUR server check sign-in tokens? Cloudflare turns bad ones away first on live, so this asks our server directly.
// Runs inside the test copy's stand-in for Cloudflare Access (infra/test-access), which holds a signing key only the test copy trusts.
// Tokens never leave that container. See tests/README.md for the command.
//   KIND=api|mcp   LISTED=<an address on the list>   and, for the self-test only: TARGET, ISSUER, SIGN_KEY, AUDIENCES
import http from "node:http";
import { readFileSync } from "node:fs";
import { createHmac, createPrivateKey, createPublicKey } from "node:crypto";
import { exportSPKI, generateKeyPair, SignJWT } from "jose";
const { KIND: kind = "api", LISTED, ISSUER: team = "https://access.test:8443", SIGN_KEY = "/tls/sign.pem", AUDIENCES = "test-web,test-mcp" } = process.env;
if (!["api", "mcp"].includes(kind) || !LISTED?.includes("@")) { console.error("Set KIND to api or mcp, and LISTED to an address on the list."); process.exit(2); }
const target = new URL(process.env.TARGET ?? (kind === "api" ? "http://api:3000/api/me" : "http://mcp:3001/mcp"));
const [AUD, OTHER_AUD] = kind === "api" ? AUDIENCES.split(",") : AUDIENCES.split(",").reverse();
const [user, domain] = LISTED.split("@");
const signingKey = createPrivateKey(readFileSync(SIGN_KEY)), good = { privateKey: signingKey, publicKey: createPublicKey(signingKey) };
const rogue = await generateKeyPair("RS256");
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}: ${detail}`); };
const hello = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } });
const ask = (headers) => new Promise((resolve) => {
  const mcp = kind === "mcp";
  const q = http.request(target, { method: mcp ? "POST" : "GET", headers: { host: "pipeline.test", ...(mcp ? { "content-type": "application/json", accept: "application/json, text/event-stream" } : {}), ...headers } }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => resolve({ status: r.statusCode, text: t })); });
  q.on("error", (e) => resolve({ status: 0, text: e.message })); q.end(mcp ? hello : undefined);
});
const now = Math.floor(Date.now() / 1000);
const mint = async ({ key = good.privateKey, kid = "test", ...over } = {}) => {
  const claims = { aud: [AUD], iss: team, email: LISTED, type: "app", iat: now, nbf: now - 5, exp: now + 600, sub: "test-subject", ...over };
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
  return new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid, typ: "JWT" }).sign(key);
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const H = (t) => ({ "Cf-Access-Jwt-Assertion": t });
const valid = await mint(), [head, payload, signature] = valid.split(".");
const accept = async (what, h) => { const r = await ask(h); say(r.status === 200, `accepted: ${what}`, r.status); };
const refuse = async (what, h) => { const r = await ask(h); say([401, 403].includes(r.status) && !/\bat .+:\d+:\d+|select |postgres/i.test(r.text), `refused: ${what}`, r.status); };
await accept("a proper token (control)", H(valid));
await refuse("no token", {});
await refuse("email header alone", { "Cf-Access-Authenticated-User-Email": LISTED });
await refuse("expired an hour ago", H(await mint({ exp: now - 3600, iat: now - 7200, nbf: now - 7200 })));
await refuse("no expiry", H(await mint({ exp: undefined })));
await refuse("not valid until tomorrow", H(await mint({ nbf: now + 86400 })));
await refuse(`the ${kind === "api" ? "agent" : "people"} application's audience`, H(await mint({ aud: [OTHER_AUD] })));
await refuse("no audience", H(await mint({ aud: undefined })));
await refuse("another issuer", H(await mint({ iss: "https://evil.example.com" })));
await refuse("issuer that only starts like ours", H(await mint({ iss: `${team}.evil.example.com` })));
await refuse("signed with a stranger's key under our key's name", H(await mint({ key: rogue.privateKey })));
await refuse("unknown key name", H(await mint({ key: rogue.privateKey, kid: "other" })));
await refuse("unsigned", H(`${b64({ alg: "none" })}.${payload}.`));
await refuse("signature removed", H(`${head}.${payload}.`));
const hs = `${b64({ alg: "HS256", kid: "test" })}.${payload}`;
await refuse("HS256 signed with our public key", H(`${hs}.${createHmac("sha256", await exportSPKI(good.publicKey)).update(hs).digest("base64url")}`));
await refuse("payload altered after signing", H(`${head}.${b64({ aud: [AUD], iss: team, email: LISTED, type: "app", exp: now + 99999 })}.${signature}`));
await refuse("not a token at all", H("x.y.z"));
await refuse("wrong token type", H(await mint({ type: "org" })));
await refuse("neither person nor named credential", H(await mint({ email: undefined })));
const service = await mint({ email: undefined, sub: "", common_name: "abc.access" });
if (kind === "api") {
  for (const e of ["stranger@example.com", `${LISTED}.evil.example`, `${user}+x@${domain}`, `x${LISTED}`, LISTED.slice(0, -1), LISTED.replace("e", "\u0435"), ""])
    await refuse(`correctly signed, but not listed: ${e.replace(user, "<name>") || "empty"}`, H(await mint({ email: e })));
  await refuse("an unlisted token with a listed email header", { ...H(await mint({ email: "stranger@example.com" })), "Cf-Access-Authenticated-User-Email": LISTED });
  await refuse("an agent service token", H(service));
  await accept("listed person, capitals in the address", H(await mint({ email: LISTED.toUpperCase() })));
} else {
  await accept("agent service token", H(service));
  const r = await ask({ ...H(valid), origin: "https://evil.example.com" });
  say([401, 403].includes(r.status), "refused: a web page on another site", r.status);
}
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
