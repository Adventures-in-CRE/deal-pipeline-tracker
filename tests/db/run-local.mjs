// Runs every database script against a throwaway Postgres with this commit's migrations,
// then breaks one rule at a time to show that the scripts notice (X17).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { readFileSync } from "node:fs";
import { startTestServer } from "../../packages/core/src/testing.ts";
const here = dirname(fileURLToPath(import.meta.url)), core = join(here, "../../packages/core");
const run = (file, env, args = [], cwd = here) => new Promise((done) => {
  let out = "";
  const c = spawn(process.execPath, [file, ...args], { cwd, env: { ...process.env, ACCESS_TEAM_DOMAIN: "", ...env } });
  c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); c.on("close", (code) => done({ code, out }));
});
// Every job has its own database, so a few can run side by side.
const sideBySide = async (jobs, work, limit = 4) => { const left = [...jobs]; await Promise.all(Array.from({ length: limit }, async () => { while (left.length) await work(left.shift()); })); };
const show = (r) => r.out.split("\n").filter((l) => /^FAIL|PASSED|FAILED|Error/.test(l)).map((l) => `    ${l}`).join("\n");
let failed = 0;
const server = await startTestServer();
const load = async () => {
  const db = await server.createDatabase();
  const r = await run(join(core, "src/cli/import-samples.ts"), { DATABASE_URL_OWNER: db.owner }, [join(here, "../../data/sample-deals.json")], core);
  if (r.code) throw new Error(`Sample load failed: ${r.out}`);
  return db;
};
const envs = (db) => ({
  "check-samples.mjs": { DATABASE_URL: db.agent }, "agent-attack.mjs": { DATABASE_URL: db.agent }, "human-attack.mjs": { DATABASE_URL: db.human },
  "rules.mjs": { DATABASE_URL: db.agent }, "race.mjs": { DATABASE_URL: db.agent, HUMAN_URL: db.human },
});
try {
  console.log("Scripts against this commit");
  await sideBySide(["check-samples.mjs", "agent-attack.mjs", "human-attack.mjs", "rules.mjs", "race.mjs"], async (f) => {
    const r = await run(join(here, f), envs(await load())[f]);
    if (r.code) failed++;
    console.log(`  ${r.code ? "FAIL" : "PASS"}  ${f} (${(r.out.match(/^PASS/gm) ?? []).length} checks passed)`);
    if (r.code || process.argv.includes("-v")) console.log(process.argv.includes("-v") ? r.out : show(r));
  });
  const swap = (fn, from, to) => `do $x$ declare s text; t text; begin select pg_get_functiondef(p.oid) into s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = '${fn}';
    t := replace(s, $a$${from}$a$, $a$${to}$a$); if s = t then raise exception 'nothing to break in ${fn}'; end if; execute t; end $x$`;
  const breaks = [
    ["agent-attack.mjs", "approval trigger removed", "drop trigger deals_before_update on app.deals", /FAIL  move Underwriting to LOI/],
    ["agent-attack.mjs", "agent allowed to write decisions", "grant insert on app.stage_decisions to app_agent; drop trigger decisions_before_insert on app.stage_decisions", /FAIL .*approve/],
    ["agent-attack.mjs", "history can be edited", "grant update, delete on app.history to app_agent; drop trigger history_append_only on app.history", /FAIL  (edit|delete) history/],
    ["human-attack.mjs", "approval need not move the deal", "drop trigger approval_used_at_commit on app.stage_decisions", /FAIL  approve without moving/],
    ["human-attack.mjs", "approvals reusable", swap("deals_before_update", "and x.used_at is null", ""), /FAIL  reuse a spent approval/],
    ["human-attack.mjs", "old screens accepted", swap("decisions_before_insert", "new.seen_key_version <> d.key_version or r.key_version <> d.key_version", "false"), /FAIL  approve from an old screen/],
    ["rules.mjs", "average suite limit off by one", swap("compute_buy_box", "a < 7500 * b", "a <= 7500 * b"), /FAIL  average suite exactly 7,500/],
    ["rules.mjs", "Drive no longer matches Dr", swap("normalize_street", "('DRIVE','DR'),", ""), /FAIL  same property: Dr for Drive/],
    ["check-samples.mjs", "one sample price altered", "insert into app.facts (deal_id, field, value_num, source, source_date) select id, 'price', 99, 't', app.today() from app.deals where name = 'Magnolia Commerce Center'", /FAIL  Magnolia Commerce Center: pass/],
    ["race.mjs", "duplicate check and unique rule removed", `${swap("facts_after_insert", "if dup is not null and", "if false and")}; drop index app.deals_one_per_property`, /FAIL .*same property added twice/],
  ];
  // Issue 21. Today the rules let hidden characters in, so this check fails; with a stand-in fix it must pass.
  console.log("Issue 21 check, today's rules and with a stand-in fix");
  const fix = readFileSync(join(here, "hidden-chars-fix.sql"), "utf8");
  await sideBySide([["agent", false], ["human", false], ["agent", true], ["human", true]], async ([who, fixed]) => {
    const d = await load();
    if (fixed) { const o = new pg.Client({ connectionString: d.owner }); await o.connect(); await o.query(fix); await o.end(); }
    const r = await run(join(here, "hidden-chars.mjs"), { DATABASE_URL: d[who] });
    const n = (r.out.match(/^FAIL/gm) ?? []).length;
    if (fixed && r.code) { failed++; console.log(show(r)); }
    console.log(`  ${fixed ? (r.code ? "FAIL" : "PASS") : "INFO"}  hidden-chars.mjs as ${who}, ${fixed ? "with the stand-in fix: must pass" : `today's rules: ${n} fields let hidden characters in (issue 21)`}`);
  });
  { const d = await load(); const r = await run(join(here, "lookalike.mjs"), { DATABASE_URL: d.agent });
    console.log(`  INFO  lookalike.mjs on this commit: ${r.out.trim().split("\n").at(-1)} (PR 29 makes it pass)`);
    if (/FAIL  control/.test(r.out)) { failed++; console.log(show(r)); } }
  console.log("Same scripts with one rule broken. Each must fail");
  await sideBySide(breaks, async ([file, what, sql, line]) => {
    const broken = await load(), owner = new pg.Client({ connectionString: broken.owner });
    await owner.connect(); await owner.query(sql); await owner.end();
    const r = await run(join(here, file), envs(broken)[file]);
    const noticed = r.code === 1 && line.test(r.out);
    if (!noticed) { failed++; console.log(show(r)); }
    console.log(`  ${noticed ? "PASS" : "FAIL"}  ${file} notices: ${what}`);
  });
} finally { await server.stop(); }
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
