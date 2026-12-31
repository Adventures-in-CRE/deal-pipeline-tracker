// S5: can another website make a signed-in person's browser change data? Test copy or local only.
//   node web/cross-site.mjs routes.json     The test copy signs each port in, so no cookie is needed; set COOKIE if one is.
// routes.json, written from the final build: { "url": "http://localhost:4002", "origin": "http://localhost:4002", "check": "/api/deals/<id>",
//   "routes": [{ "method": "POST", "path": "/api/...", "body": {...} }] }   Each body must be a change that works.
import { readFileSync } from "node:fs";
import http from "node:http";
const plan = JSON.parse(readFileSync(process.argv[2], "utf8")), base = new URL(plan.url);
if (!["localhost", "127.0.0.1"].includes(base.hostname)) { console.error("Test copy or local only."); process.exit(2); }
const auth = process.env.COOKIE ? { cookie: process.env.COOKIE } : {};
const send = (method, path, headers, body) => new Promise((resolve) => {
  const q = http.request(new URL(path, base), { method, headers: { ...auth, ...headers, ...(body ? { "content-length": Buffer.byteLength(body) } : {}) } }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => resolve({ status: r.statusCode, text: t })); });
  q.on("error", (e) => resolve({ status: 0, text: e.message })); q.end(body);
});
let failed = 0;
const say = (ok, what) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); };
const JSON_TYPE = { "content-type": "application/json" }, EVIL = "https://evil.example.com";
const state = async () => (await send("GET", plan.check, {})).text;
for (const r of plan.routes) {
  const body = JSON.stringify(r.body ?? {}), name = `${r.method} ${r.path}`, before = await state();
  const form = new URLSearchParams(Object.entries(r.body ?? {}).map(([k, v]) => [k, String(v)])).toString();
  const cases = [
    ["another site", { ...JSON_TYPE, origin: EVIL, "sec-fetch-site": "cross-site" }, body],
    ["a look-alike address", { ...JSON_TYPE, origin: `${plan.origin}.evil.example.com` }, body],
    ["a sibling site", { ...JSON_TYPE, origin: "https://www.example.com", "sec-fetch-site": "same-site" }, body],
    ["a hidden page (Origin: null)", { ...JSON_TYPE, origin: "null" }, body],
    ["a plain form", { "content-type": "application/x-www-form-urlencoded", origin: EVIL }, form],
    ["JSON sent as text", { "content-type": "text/plain", origin: EVIL }, body],
    ["no origin at all, as text", { "content-type": "text/plain" }, body],
  ];
  for (const [what, h, b] of cases) { const x = await send(r.method, r.path, h, b); say(x.status >= 400 && x.status < 500, `${name} from ${what}: ${x.status}`); }
  const get = await send("GET", r.path, { origin: EVIL });
  say((await state()) === before, `${name}: data unchanged, including after a GET (${get.status})`);
  const own = await send(r.method, r.path, { ...JSON_TYPE, origin: plan.origin, "sec-fetch-site": "same-origin" }, body);
  say(own.status >= 200 && own.status < 300 && (await state()) !== before, `control: ${name} from our own app works: ${own.status}`);
}
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
