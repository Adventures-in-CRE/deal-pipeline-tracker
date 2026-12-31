// S6: looks for our real secrets, and for secret-shaped text, in git history, folders and piped logs.
//   node server/scan-secrets.mjs [folder or file ...]          ssh deal-pipeline 'docker logs ...' 2>&1 | node server/scan-secrets.mjs --stdin
// Prints where, and which secret file it came from. Never prints a value.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
const dir = process.env.SECRETS_DIR ?? join(homedir(), ".secrets/deal-pipeline");
// Identifiers, not secrets, by name. The list is printed so that a wrong guess is visible.
const PUBLIC = /^access-(team-domain|aud)|(client-id|account-id|zone-id|tunnel-id|app-id|policy-id|token-id)|\.pub$/;
const walk = (p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => !["node_modules", ".git"].includes(f)).flatMap((f) => walk(join(p, f))) : [p]);
if (!existsSync(dir)) { console.error("The secrets folder is missing, so nothing could be compared. Not a pass."); process.exit(2); }
const skipped = [], secrets = [];
for (const f of walk(dir)) {
  const name = relative(dir, f).replaceAll("\\", "/");
  if (PUBLIC.test(name.split("/").pop())) { skipped.push(name); continue; }
  const text = readFileSync(f, "utf8").trim();
  for (const v of new Set([text, ...text.split(/\r?\n/).map((l) => l.replace(/^[A-Za-z_]+=/, "").trim())])) if (v.length >= 16) secrets.push({ name, v });
}
if (!secrets.length) { console.error("No secrets were loaded, so nothing could be compared. Not a pass."); process.exit(2); }
const SHAPES = { "private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/, "signed token": /eyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]{20,}/, "database login": /postgres(?:ql)?:\/\/[^\s:/@]+:(?!\$|<|ci-only)[^\s@/$`]{8,}@/, "DigitalOcean key": /dop_v1_[a-f0-9]{40,}/, "Cloudflare access secret": /CF-Access-Client-Secret["']?\s*[:=]\s*["']?[a-f0-9]{40,}/i };
const hits = new Set(), looked = [];
const look = (where, text) => {
  for (const s of secrets) if ([s.v, encodeURIComponent(s.v), Buffer.from(s.v).toString("base64")].some((v) => text.includes(v))) hits.add(`${where}: value of ${s.name}`);
  for (const [k, r] of Object.entries(SHAPES)) if (r.test(text)) hits.add(`${where}: looks like a ${k}`);
};
const args = process.argv.slice(2), stdin = args.includes("--stdin"), targets = args.filter((a) => a !== "--stdin");
if (stdin) { const t = readFileSync(0, "utf8"); if (!t.trim()) { console.error("Nothing was piped in. Not a pass."); process.exit(2); } look("piped text", t); looked.push(`${t.length} characters piped in`); }
for (const t of targets) { const files = walk(t); for (const f of files) look(f, readFileSync(f, "latin1")); looked.push(`${files.length} files in ${t}`); }
if (!stdin && !targets.length) {
  const root = process.env.SCAN_REPO ?? fileURLToPath(new URL("../..", import.meta.url));
  const git = (...a) => spawnSync("git", ["-C", root, ...a], { encoding: "latin1", maxBuffer: 1 << 30 }).stdout;
  // Every version of every file on every fetched branch, and every commit message.
  const objects = git("rev-list", "--objects", "--all").split("\n").filter(Boolean);
  if (!objects.length) { console.error("No git history found. Not a pass."); process.exit(2); }
  for (const line of objects) { const [id, ...p] = line.split(" "); const type = git("cat-file", "-t", id).trim(); if (type !== "tree") look(`git ${type} ${id.slice(0, 8)} ${p.join(" ")}`, git("cat-file", "-p", id)); }
  looked.push(`${objects.length} git objects on every fetched branch`);
}
for (const h of hits) console.log(`FAIL  ${h}`);
console.log(`Looked at ${looked.join(", ")}.\nCompared ${new Set(secrets.map((s) => s.name)).size} secret files. Treated as not secret: ${skipped.join(", ") || "none"}.`);
console.log(hits.size ? `${hits.size} FOUND` : "ALL PASSED");
process.exitCode = hits.size ? 1 : 0;
