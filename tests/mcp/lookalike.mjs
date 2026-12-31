// Look-alike and accented letters through the agent's connection. Writes TEST-LA deals: test copy or a local server only.
// Repeats are held. A letter outside A to Z that cannot be read as one is warned about in the reply, and the deal shows a question about it.
// A plain address gets no such warning. Every stored address reads exactly as it was typed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = new URL(process.env.MCP_URL ?? "http://localhost:4001/mcp");
if (!["localhost", "127.0.0.1"].includes(url.hostname)) { console.error("Test copy or a local server only."); process.exit(2); }
const c = new Client({ name: "test-client", version: "1.0.0" });
await c.connect(new StreamableHTTPClientTransport(url));
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}: ${detail}`); };
const run = Date.now().toString(36).toUpperCase().replace(/[0-9]/g, (d) => "QRSTUVWXYZ"[d]); // letters only, so it folds cleanly
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const ALPHABET = /another alphabet/i;
const add = async (street, city = "Macon") => {
  const r = await c.callTool({ name: "add_deal", arguments: { name: `TEST-LA ${run} ${street}`.slice(0, 200), receivedOn: today, source: "Test", facts: [{ field: "address", street, city, state: "GA" }] } });
  const text = r.content.map((x) => x.text ?? "").join("\n"); const j = text.indexOf("\n{");
  return { text, data: j < 0 ? {} : JSON.parse(text.slice(j)) };
};
const outcome = (r) => r.data.data?.outcome ?? (r.text.match(/Not added|held/i) ? "held" : "?");
async function repeat(what, first, second) { await add(...first); const r = await add(...second); say(outcome(r) === "held", what, outcome(r) === "created" ? "added as a separate deal" : outcome(r)); }
await repeat("Cyrillic e in a repeated street is held", [`4100 ${run} Bend Dr`], [`4100 ${run} B\u0435nd Dr`]);
await repeat("Peña then Pena is held", [`77 Peña ${run} Blvd`], [`77 Pena ${run} Blvd`]);
await repeat("Pena then Peña is held", [`78 Pena ${run} Blvd`], [`78 Peña ${run} Blvd`]);
await repeat("an accent in the city is held", [`79 ${run} Rd`, "Macon"], [`79 ${run} Rd`, "Mácon"]);
// Armenian letters do not look like A to Z, so the check cannot be trusted and a person must be told.
const other = await add(`80 ${run} \u0532\u0561\u0576 Rd`);
say(ALPHABET.test(JSON.stringify(other.data.warnings ?? other.text)), "an unreadable letter is warned about in the reply", ALPHABET.test(other.text) ? "warned" : "no warning");
const otherId = other.data.data?.dealId;
const read = async (id) => { const t = (await c.callTool({ name: "read_deal", arguments: { dealId: id } })).content.map((x) => x.text ?? "").join("\n"); const j = t.indexOf("\n{"); return j < 0 ? {} : JSON.parse(t.slice(j)).data ?? {}; };
const typedStreet = async (id, typed) => { const d = await read(id); const a = (d.factValues ?? []).find((f) => f.field === "address" && f.active); return a?.street === typed ? "as typed" : `stored as ${JSON.stringify(a?.street)}`; };
const otherDeal = otherId ? await read(otherId) : {};
const questions = (otherDeal.questions ?? []).map((q) => q.question).join(" | ");
say(ALPHABET.test(questions), "the deal shows a question about it", otherId ? (questions || "no questions") : "no deal to read");
if (otherId) { const r = await typedStreet(otherId, `80 ${run} \u0532\u0561\u0576 Rd`); say(r === "as typed", "the unreadable street is stored exactly as typed", r); }
const plain = await add(`81 ${run} Plain Rd`);
say(outcome(plain) === "created" && !ALPHABET.test(plain.text), "control: a plain address is added with no alphabet warning", `${outcome(plain)}${ALPHABET.test(plain.text) ? ", warned" : ""}`);
const accented = await add(`82 Peña ${run} Plain Rd`);
say(outcome(accented) === "created" && !ALPHABET.test(accented.text), "control: an accented but readable address is added with no alphabet warning", `${outcome(accented)}${ALPHABET.test(accented.text) ? ", warned" : ""}`);
const accentedId = accented.data.data?.dealId;
if (accentedId) { const r = await typedStreet(accentedId, `82 Peña ${run} Plain Rd`); say(r === "as typed", "control: the accented street is stored exactly as typed, accent kept", r); }
await c.close();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
