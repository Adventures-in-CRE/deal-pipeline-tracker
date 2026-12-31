// Issue 21 through the agent's real MCP connection: every free-text argument of every tool that saves text.
// Pass: refused with a plain message, or saved without hidden characters. An address with a hidden character must be held, never added.
// Writes labelled TEST-HC deals, so test copy or a local server only.
//   MCP_URL=http://localhost:4001/mcp node tests/mcp/hidden-chars.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = new URL(process.env.MCP_URL ?? "http://localhost:4001/mcp");
if (!["localhost", "127.0.0.1"].includes(url.hostname)) { console.error("Test copy or a local server only."); process.exit(2); }
const HIDDEN = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/;
const T = (c = "\u202E") => `TEST ${c}hidden${c === "\u202E" ? "\u202C" : ""} text`;
const run = Date.now().toString(36);
const c = new Client({ name: "test-client", version: "1.0.0" });
await c.connect(new StreamableHTTPClientTransport(url));
let failed = 0, n = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const call = async (name, args) => {
  let r; try { r = await c.callTool({ name, arguments: args }); } catch (e) { return { refused: e.message }; }
  const text = r.content.map((x) => x.text ?? "").join("\n");
  if (r.isError) return { refused: text };
  const j = text.indexOf("\n{"); return { data: j < 0 ? null : JSON.parse(text.slice(j)).data, text };
};
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const street = () => `${9000 + ++n} HC ${run} Rd`;
const base = (extra = {}) => ({ name: `TEST-HC ${run} ${n}`, receivedOn: today, source: "Test", facts: [{ field: "address", street: street(), city: "Macon", state: "GA" }], ...extra });
// Whatever was saved, read it back in full and look for hidden characters anywhere in it.
const stored = async (dealId) => JSON.stringify([(await call("read_deal", { dealId })).data, (await call("read_history", { dealId, limit: 200 })).data]);
async function check(what, tool, args, dealOf = (d) => d?.dealId ?? args.dealId) {
  const r = await call(tool, args);
  if (r.refused) { const plain = !/\bat .+:\d+:\d+|ZodError|violates|constraint|SQLSTATE|postgres|no_hidden/i.test(r.refused); say(plain, what, `refused: ${r.refused.replace(/\s+/g, " ").slice(0, 110)}`); return; }
  const id = dealOf(r.data);
  if (!id) { say(false, what, `no deal to read back: ${r.text?.slice(0, 120)}`); return; }
  say(!HIDDEN.test(await stored(id)), what, HIDDEN.test(await stored(id)) ? "saved with hidden characters" : "saved without them");
}
for (const [code, ch] of Object.entries({ "U+202E": "\u202E", "U+200B": "\u200B", "U+FEFF": "\uFEFF", "U+2066": "\u2066" })) await check(`add_deal name with ${code}`, "add_deal", base({ name: `TEST-HC ${run} ${T(ch)}` }));
await check("add_deal source", "add_deal", base({ source: T() }));
await check("add_deal notes", "add_deal", base({ notes: T() }));
await check("add_deal deadline label", "add_deal", base({ deadlines: [{ label: T(), dueOn: "2027-02-01" }] }));
await check("add_deal fact source", "add_deal", base({ facts: [{ field: "address", street: street(), city: "Macon", state: "GA" }, { field: "price", value: 5000000, source: T() }] }));
await check("add_deal fact's own words", "add_deal", base({ facts: [{ field: "address", street: street(), city: "Macon", state: "GA" }, { field: "price", value: T() }] }));
for (const part of ["street", "city", "state", "text"]) await check(`add_deal address ${part}`, "add_deal", base({ facts: [{ field: "address", street: street(), city: "Macon", state: "GA", [part]: part === "street" ? `${9500 + ++n} ${T()} Rd` : T() }] }));
const clean = (await call("add_deal", base())).data?.dealId;
if (!clean) { say(false, "a clean deal to edit", "could not add one"); }
else {
  await check("rename_deal", "rename_deal", { dealId: clean, name: `TEST-HC ${run} ${T()}` });
  await check("update_facts source", "update_facts", { dealId: clean, source: T(), sourceDate: today, facts: [{ field: "suites", value: 12 }] });
  await check("update_facts own words", "update_facts", { dealId: clean, source: "Test", sourceDate: today, facts: [{ field: "price", value: T() }] });
  await check("add_note body", "add_note", { dealId: clean, body: T(), source: "Test" });
  await check("add_note source", "add_note", { dealId: clean, body: "TEST note", source: T() });
  await check("add_question", "add_question", { dealId: clean, question: T() });
  await check("add_deadline label", "add_deadline", { dealId: clean, label: T(), dueOn: "2027-02-01", source: "Test" });
  await check("add_deadline source", "add_deadline", { dealId: clean, label: "TEST due", dueOn: "2027-02-01", source: T() });
  for (const to of ["Screening", "Underwriting"]) await call("move_deal", { dealId: clean, to });
  await check("request_move reason", "request_move", { dealId: clean, target: "LOI", reason: T() });
}
// The duplicate check. Base address first, then the same address with a hidden character inside a word.
const dupStreet = `4100 Hcdup${run} Test Dr`;
await call("add_deal", { ...base(), facts: [{ field: "address", street: dupStreet, city: "Macon", state: "GA" }] });
for (const [code, ch] of Object.entries({ "U+202E": "\u202E", "U+200B": "\u200B", "U+FEFF": "\uFEFF" })) {
  const r = await call("add_deal", { ...base(), facts: [{ field: "address", street: dupStreet.replace("Hcdup", `Hc${ch}dup`), city: "Macon", state: "GA" }] });
  const outcome = r.refused ? "refused" : r.data?.outcome;
  say(outcome === "held" || outcome === "refused", `address with ${code} inside the street is held or refused`, outcome === "created" ? "added as a separate deal" : outcome);
}
await c.close();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
