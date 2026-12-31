// S3: what the droplet answers when asked directly. Run: node web/ports.mjs <our droplet's address> [expected ports]
// A short list of ports, four at a time. The server's own list of listening ports (tests/README.md) covers the rest.
import net from "node:net";
import http from "node:http";
import https from "node:https";
const host = process.argv[2], expected = (process.argv[3] ?? "22").split(",").map(Number);
if (!net.isIP(host ?? "")) { console.error("Give the droplet's address."); process.exit(2); }
const ports = [21, 22, 25, 53, 80, 111, 443, 2019, 2375, 2376, 3000, 3001, 3306, 4000, 4001, 5000, 5173, 5432, 5433, 6379, 6432, 8000, 8080, 8443, 8888, 9000, 9090, 9100, 9229, 20241, 27017, 60123, ...expected];
const open = (port) => new Promise((r) => { const s = net.connect({ host, port, timeout: 3000 }); const end = (v) => { s.destroy(); r(v); }; s.on("connect", () => end(true)).on("timeout", () => end(false)).on("error", () => end(false)); });
const byNumber = (a, b) => a - b, found = [];
const left = [...new Set(ports)];
await Promise.all(Array.from({ length: 4 }, async () => { while (left.length) { const p = left.shift(); if (await open(p)) found.push(p); } }));
let failed = found.sort(byNumber).join() === expected.sort(byNumber).join() ? 0 : 1;
console.log(`${failed ? "FAIL" : "PASS"}  open ports: ${found.join(", ") || "none"} (expected ${expected.join(", ")})`);
for (const [name, lib, port] of [["http", http, 80], ["https", https, 443]]) {
  const r = await new Promise((resolve) => {
    const q = lib.request({ host, port, path: "/", timeout: 5000, rejectUnauthorized: false, servername: "pipeline.example.com", headers: { host: "pipeline.example.com" } }, (s) => { s.resume(); resolve(s.statusCode); });
    q.on("timeout", () => q.destroy()); q.on("error", () => resolve(null)); q.end();
  });
  if (r) failed++;
  console.log(`${r ? "FAIL" : "PASS"}  ${name} asked by address with our name: ${r ?? "no answer"}`);
}
console.log(failed ? "FAILED" : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
