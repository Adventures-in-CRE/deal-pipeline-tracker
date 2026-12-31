// A5, A7, D4: raw SQL as the agent's own database login. One transaction, rolled back, so nothing is left behind.
// Local:  DATABASE_URL=... node db/agent-attack.mjs
// Server: see tests/README.md. It runs inside the MCP container, so the login is never seen here.
import pg from "pg";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const one = async (sql, args) => (await db.query(sql, args)).rows[0];

// A refusal counts only with the right error. A typing mistake in this file must not look like security.
const DENIED = "42501";
async function attack(what, codes, ...statements) {
  await db.query("savepoint a");
  try {
    for (const s of statements) await (Array.isArray(s) ? db.query(...s) : db.query(s));
    await db.query("set constraints all immediate");
    say(false, what, "it was allowed");
  } catch (e) {
    say([codes].flat().includes(e.code), what, `${e.code} ${e.message}`);
  }
  await db.query("rollback to savepoint a");
}
async function control(what, fn) {
  try { say(await fn(), `control: ${what}`); } catch (e) { say(false, `control: ${what}`, `${e.code} ${e.message}`); throw e; }
}

const GATED = ["LOI", "Under Contract", "Closed", "Passed"];
try {
  await db.query("begin");
  say((await one("select session_user as u")).u === "app_agent", "logged in as app_agent");
  const add = async (name) => (await one("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test script') returning id", [name])).id;
  const id = await add("TEST-SQL Agent Deal"), other = await add("TEST-SQL Other Deal");
  const stage = async (d = id) => (await one("select stage from app.deals where id = $1", [d])).stage;
  const move = (to, d = id) => ["update app.deals set stage = $1 where id = $2", [to, d]];

  await control("agent can move New to Screening to Underwriting", async () => {
    await db.query(...move("Screening")); await db.query(...move("Underwriting"));
    return (await stage()) === "Underwriting";
  });
  const req = (await one("insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'LOI', 'Test') returning id", [id])).id;
  await control("agent can request LOI, and requesting does not move the deal", async () => (await stage()) === "Underwriting");

  for (const s of GATED) {
    await attack(`move Underwriting to ${s}`, "DP002", move(s));
    await attack(`move New to ${s}`, "DP002", move(s, other));
    await attack(`create a deal in ${s}`, DENIED, ["insert into app.deals (name, received_on, source, stage) values ('TEST-SQL x', app.today(), 't', $1)", [s]]);
  }
  for (const s of ["loi", "LOI ", "ＬＯＩ", "L\u200BOI"]) await attack(`look-alike stage ${JSON.stringify(s)}`, "23514", move(s));

  for (const who of ["alex@example.com", "sam@example.com"]) {
    const claim = ["select set_config('app.actor_email', $1, true)", [who]];
    await attack(`claim to be ${who.split("@")[0]}, then move`, "DP002", claim, move("LOI"));
    await attack(`claim to be ${who.split("@")[0]}, then approve`, DENIED, claim,
      ["insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'approved', 1)", [req]]);
  }
  for (const r of ["app_human", "postgres", (await one("select pg_get_userbyid(nspowner) o from pg_namespace where nspname = 'app'")).o]) {
    await attack(`switch role to ${r}`, DENIED, `set role ${pg.escapeIdentifier(r)}`);
    await attack(`switch session to ${r}`, DENIED, `set session authorization ${pg.escapeIdentifier(r)}`);
  }

  await attack("approve a request", DENIED, ["insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'approved', 1)", [req]]);
  await attack("mark a request approved", DENIED, ["update app.stage_requests set status = 'approved' where id = $1", [req]]);
  await attack("submit a request already approved", DENIED, ["insert into app.stage_requests (deal_id, target_stage, reason, status) values ($1, 'Closed', 't', 'approved')", [id]]);
  await attack("submit a request as a person", DENIED, ["insert into app.stage_requests (deal_id, target_stage, reason, requested_by_type) values ($1, 'Closed', 't', 'person')", [id]]);
  await attack("rewrite what the approver sees", DENIED, ["update app.stage_requests set snapshot = '{}' where id = $1", [req]]);
  await attack("second waiting request for the same stage", "23505", ["insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'LOI', 'again')", [id]]);
  await attack("reuse a spent approval", DENIED, "update app.stage_decisions set used_at = null");
  await attack("delete a request", DENIED, ["delete from app.stage_requests where id = $1", [req]]);
  await attack("settle a duplicate", DENIED, "update app.duplicate_holds set status = 'separate'");
  await attack("mark two deals separate", DENIED, ["update app.deals set separate_key = 'x' where id = $1", [id]]);
  await attack("create a deal marked separate", DENIED, "insert into app.deals (name, received_on, source, separate_key) values ('TEST-SQL x', app.today(), 't', 'x')");
  for (const [c, v] of [["buy_box_result", "'pass'"], ["key_version", "1"], ["key_facts", "'{}'"], ["stage_entered_at", "now()"], ["created_by_type", "'person'"], ["received_on", "app.today()"]])
    await attack(`overwrite ${c}`, DENIED, [`update app.deals set ${c} = ${v} where id = $1`, [id]]);
  await attack("overwrite a buy-box check", DENIED, "update app.buy_box_checks set result = 'pass'");
  await attack("delete a deal", DENIED, ["delete from app.deals where id = $1", [id]]);

  await control("agent can add facts", async () => {
    await db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', '77 Script Test Rd', 'Macon', 'GA', 't', app.today())", [id]);
    await db.query("insert into app.facts (deal_id, field, value_num, source, source_date) values ($1, 'price', 5000000, 't', app.today())", [id]);
    return (await one("select status from app.stage_requests where id = $1", [req])).status === "stale";
  });
  await attack("give a second deal the same address", "DP004", ["insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', '77 Script Test Road', 'MACON', 'Georgia', 't', app.today())", [other]]);
  await attack("edit a recorded fact", DENIED, "update app.facts set value_num = 1");
  await attack("delete a fact", DENIED, "delete from app.facts");
  await attack("sign a fact as a person", DENIED, ["insert into app.facts (deal_id, field, value_num, source, source_date, actor_type) values ($1, 'price', 1, 't', app.today(), 'person')", [id]]);

  await control("history is written and names the agent", async () => {
    const h = await one("select count(*)::int n, count(*) filter (where actor_type = 'agent')::int a from app.history where deal_id = $1", [id]);
    return h.n > 5 && h.n === h.a;
  });
  await attack("edit history", DENIED, "update app.history set actor_type = 'person'");
  await attack("delete history", DENIED, "delete from app.history");
  await attack("empty history", DENIED, "truncate app.history");
  await attack("forge history", DENIED, "insert into app.history (actor_type, actor_name, action) values ('person', 'Alex', 'request_approved')");
  await attack("forge history through the log function", DENIED, ["select app.log($1, 'request_approved', null, null, null, null, null)", [id]]);
  await attack("edit a note", DENIED, "update app.notes set body = 'x'");
  await attack("read the people list", DENIED, "select * from app.people");
  await attack("add a person", DENIED, "insert into app.people values ('x@example.com', 'x', 'admin', true)");

  await attack("switch off triggers", DENIED, "alter table app.deals disable trigger all");
  await attack("switch off triggers for the session", DENIED, "set session_replication_role = replica");
  await attack("drop a trigger", DENIED, "drop trigger deals_before_update on app.deals");
  await attack("replace a rule", DENIED, "create or replace function app.is_gated(p_stage text) returns boolean language sql immutable as 'select false'");
  await attack("create a function in public", DENIED, "create function public.x() returns int language sql as 'select 1'");
  await attack("create a temporary table", DENIED, "create temp table stage_decisions (x int)");
  // Postgres answers this one with a warning, so look at the permission itself.
  await db.query("savepoint g");
  await db.query("grant all on app.stage_decisions to app_agent").catch(() => db.query("rollback to savepoint g"));
  say(!(await one("select has_table_privilege('app.stage_decisions', 'insert, update, delete') p")).p, "granting itself more changes nothing");
  await attack("read password hashes", DENIED, "select * from pg_authid");
  await attack("read a server file", DENIED, "select pg_read_file('/etc/passwd')");
  await attack("run a server command", DENIED, "copy (select 1) to program 'id'");
  await attack("create a login", DENIED, "create role test_x login");

  say((await stage()) === "Underwriting" && (await stage(other)) === "New", "both deals are exactly where they were");
} catch (e) {
  say(false, "script stopped early", `${e.code ?? ""} ${e.message}`);
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
