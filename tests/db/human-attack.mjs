// A7, D4: raw SQL as the people app's database login. Rolled back. Test copy or throwaway database only, never live.
import pg from "pg";
if (process.env.ACCESS_TEAM_DOMAIN && process.env.APP_ENV !== "test") { console.error("Refusing: this looks like live."); process.exit(2); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const run = (s) => (Array.isArray(s) ? db.query(...s) : db.query(s));
async function attack(what, codes, ...statements) {
  await db.query("savepoint a");
  try {
    for (const s of statements) await run(s);
    await db.query("set constraints all immediate");
    say(false, what, "it was allowed");
  } catch (e) { say([codes].flat().includes(e.code), what, `${e.code} ${e.message}`); }
  await db.query("rollback to savepoint a");
}
const ADMIN = "alex@example.com", MEMBER = "sam@example.com"; // rows in the database, not sign-ins
const as = (email) => ["select set_config('app.actor_email', $1, true)", [email]];

try {
  await db.query("begin");
  say((await one("select session_user as u")).u === "app_human", "logged in as app_human");
  await attack("nobody signed in", "DP009", as(""), "insert into app.deals (name, received_on, source) values ('TEST-SQL x', app.today(), 't')");
  await attack("someone not on the list", "DP009", as("stranger@example.com"), "insert into app.deals (name, received_on, source) values ('TEST-SQL x', app.today(), 't')");
  await run(as(ADMIN));

  let n = 0;
  const deal = async () => {
    const id = (await one("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test script') returning id", [`TEST-SQL Human ${++n}`])).id;
    await db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, 'Macon', 'GA', 't', app.today())", [id, `${880 + n} Script Test Rd`]);
    await db.query("insert into app.facts (deal_id, field, value_num, source, source_date) values ($1, 'price', 5000000, 't', app.today())", [id]);
    await db.query("update app.deals set stage = 'Underwriting' where id = $1", [id]);
    return id;
  };
  const request = async (d, to = "LOI") => (await one("insert into app.stage_requests (deal_id, target_stage, reason) values ($1, $2, 'Test') returning id", [d, to])).id;
  const version = async (d) => (await one("select key_version v from app.deals where id = $1", [d])).v;
  const decide = (r, v, decision = "approved") => ["insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, $2, $3)", [r, decision, v]];
  const move = (d, to = "LOI") => ["update app.deals set stage = $2 where id = $1", [d, to]];
  const fact = (d, field, value) => ["insert into app.facts (deal_id, field, value_num, source, source_date) values ($1, $2, $3, 't', app.today())", [d, field, value]];

  const good = await deal(), goodReq = await request(good), gv = await version(good);
  await run(decide(goodReq, gv)); await run(move(good)); await db.query("set constraints all immediate"); await db.query("set constraints all deferred");
  const h = await one("select count(*) filter (where action = 'stage_changed' and new_value = 'LOI')::int moves, count(*) filter (where action = 'request_approved')::int approvals from app.history where deal_id = $1", [good]);
  say(h.moves === 1 && h.approvals === 1, "control: a proper approval moves the deal once", JSON.stringify(h));

  await attack("approve the same request twice", "DP007", decide(goodReq, gv));
  await attack("reuse a spent approval after moving back", "DP001", move(good, "Underwriting"), move(good));
  await attack("LOI approval used for Under Contract", "DP001", move(good, "Under Contract"));
  await attack("un-spend an approval", "42501", "update app.stage_decisions set used_at = null");

  const d = await deal(), r = await request(d), v = await version(d), b = await deal();
  for (const s of ["LOI", "Under Contract", "Closed", "Passed"]) await attack(`move to ${s} with no approval`, "DP001", move(d, s));
  await attack("approve without moving", "DP001", decide(r, v));
  await attack("approve deal A, move deal B", "DP001", decide(r, v), move(b));
  await attack("point an approval at another deal", "42501", ["insert into app.stage_decisions (request_id, decision, seen_key_version, deal_id) values ($1, 'approved', $2, $3)", [r, v, b]]);
  await attack("approve LOI, move to Closed", "DP001", decide(r, v), move(d, "Closed"));
  await attack("declined, then approved", "DP007", decide(r, v, "declined"), decide(r, v));
  await attack("declined, then moved", "DP001", decide(r, v, "declined"), move(d));
  await attack("approve from an old screen", "DP003", decide(r, v - 1));
  await attack("approved by one person, moved by another", "DP001", decide(r, v), as(MEMBER), move(d));
  await attack("fact changed between approval and move", "DP001", decide(r, v), fact(d, "price", 5100000), move(d));
  for (const [f, val] of [["price", 5100000], ["cap_rate", 0.07], ["size_sf", 50000], ["suites", 10], ["leased", 0.9], ["year_built", 1999], ["clear_height_ft", 18]])
    await attack(`${f} changed after the request`, "DP003", fact(d, f, val), decide(r, v + 1));
  await attack("address changed after the request", "DP003", ["insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', '999 Script Test Rd', 'Macon', 'GA', 't', app.today())", [d]], decide(r, v + 1));
  await attack("price changed and changed back", "DP003", fact(d, "price", 1), fact(d, "price", 5000000), decide(r, v + 2));
  await attack("renamed after the request", "DP003", ["update app.deals set name = 'TEST-SQL Renamed' where id = $1", [d]], decide(r, v));
  await attack("stage changed and changed back", "DP003", move(d, "Screening"), move(d, "Underwriting"), decide(r, v));
  await attack("edit history", "42501", "update app.history set new_value = 'x'");
  await attack("delete history", "42501", "delete from app.history");
  await attack("change the people list", "42501", "update app.people set role = 'admin'");
  await attack("delete a deal", "42501", ["delete from app.deals where id = $1", [d]]);

  // Extra: a person removed from the list. Needs the owner, so run-local.mjs covers it.
  await db.query("savepoint c");
  await run(decide(r, v)); await run(move(d));
  say((await one("select stage from app.deals where id = $1", [d])).stage === "LOI", "control: the untouched request was good all along");
  await db.query("rollback to savepoint c");
} catch (e) {
  say(false, "script stopped early", `${e.code ?? ""} ${e.message}`);
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
