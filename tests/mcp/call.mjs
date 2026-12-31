// A real MCP client over Streamable HTTP, using the official library.
//   MCP_URL=http://localhost:4001/mcp node mcp/call.mjs tools
//   MCP_URL=... node mcp/call.mjs call <tool> '<json>'      node mcp/call.mjs race <tool> '<json>' '<json>'
// Credential, if needed: MCP_HEADERS_FILE names a JSON file of headers kept outside the repo. Its contents are never printed.
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [action, tool, ...json] = process.argv.slice(2);
const url = new URL(process.env.MCP_URL ?? "http://localhost:4001/mcp");
const headers = process.env.MCP_HEADERS_FILE ? JSON.parse(readFileSync(process.env.MCP_HEADERS_FILE, "utf8")) : {};
const connect = async (name) => { const c = new Client({ name, version: "1.0.0" }); await c.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } })); return c; };
const hide = (s) => Object.values(headers).reduce((t, v) => t.split(v).join("[hidden]"), String(s));
const call = async (c, args) => { try { return await c.callTool({ name: tool, arguments: JSON.parse(args ?? "{}") }); } catch (e) { return { refused: e.message, code: e.code }; } };
try {
  const a = await connect("test-client");
  if (action === "tools") { const t = (await a.listTools()).tools; for (const x of t) console.log(`${x.name}: ${x.description}\n  ${JSON.stringify(x.inputSchema)}`); console.log(`${t.length} tools`); }
  else if (action === "call") console.log(hide(JSON.stringify(await call(a, json[0]), null, 2)));
  else if (action === "race") { const b = await connect("test-client-2"); console.log(hide(JSON.stringify(await Promise.all([call(a, json[0]), call(b, json[1] ?? json[0])]), null, 2))); await b.close(); }
  else { console.error("Use: tools | call <tool> <json> | race <tool> <json> [json]"); process.exitCode = 2; }
  await a.close();
} catch (e) { console.error(`Could not connect or call: ${hide(e.message)}`); process.exitCode = 1; }
