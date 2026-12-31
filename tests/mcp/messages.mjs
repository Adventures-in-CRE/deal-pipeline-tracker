// What the agent is told when its input is wrong. Test copy or a local server only.
// A note over the limit must get a plain message, and a null character must never cause a server error.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = new URL(process.env.MCP_URL ?? "http://localhost:4001/mcp");
if (!["localhost", "127.0.0.1"].includes(url.hostname)) { console.error("Test copy or a local server only."); process.exit(2); }
const c = new Client({ name: "test-client", version: "1.0.0" });
await c.connect(new StreamableHTTPClientTransport(url));
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}: ${detail}`); };
const call = async (name, args) => { try { const r = await c.callTool({ name, arguments: args }); return { error: r.isError, text: r.content.map((x) => x.text ?? "").join("\n") }; } catch (e) { return { error: true, text: e.message }; } };
const SERVER_FAULT = /went wrong|internal|unexpected|try again later/i;
const run = Date.now().toString(36), today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const added = await call("add_deal", { name: `TEST-MSG ${run}`, receivedOn: today, source: "Test", facts: [{ field: "address", street: `55 Msg ${run} Rd`, city: "Macon", state: "GA" }] });
const dealId = (added.text.match(/"dealId":"([0-9a-f-]{36})"/) ?? [])[1];
if (!dealId) say(false, "a deal to write notes on", added.text.slice(0, 120));
else {
  const long = await call("add_note", { dealId, body: "x".repeat(10001), source: "Test" });
  say(long.error && /Notes can be up to 10,000 characters/.test(long.text), "a 10,001-character note is refused with a plain message", long.text.replace(/\s+/g, " ").slice(0, 120));
  const ok = await call("add_note", { dealId, body: "x".repeat(10000), source: "Test" });
  say(!ok.error, "control: a 10,000-character note is saved", ok.error ? ok.text.slice(0, 120) : "saved");
}
// Over the server's request size limit (256 KB): the agent must still get a readable refusal, not a dropped connection.
if (dealId) {
  const big = await call("add_note", { dealId, body: "y".repeat(300000), source: "Test" });
  say(big.error && big.text.trim().length > 0 && !/ECONNRESET|socket hang up|fetch failed|terminated/i.test(big.text), "a request over the size limit gets a readable refusal", big.text.replace(/\s+/g, " ").slice(0, 120));
}
for (const [what, tool, args] of [
  ["null character in a new deal's name", "add_deal", { name: `TEST-MSG ${run} nul\u0000name`, receivedOn: today, source: "Test", facts: [{ field: "address", street: `56 Msg ${run} Rd`, city: "Macon", state: "GA" }] }],
  ["null character in a note", "add_note", { dealId: dealId ?? "00000000-0000-0000-0000-000000000000", body: "nul\u0000note", source: "Test" }],
]) {
  const r = await call(tool, args);
  say(!(r.error && SERVER_FAULT.test(r.text)) && !/\\u0000|\u0000/.test(r.text), `${what}: saved without it, or refused plainly, never a server error`, r.error ? `refused: ${r.text.replace(/\s+/g, " ").slice(0, 100)}` : "saved");
}
await c.close();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
