// Issue 21: hidden direction and zero-width characters in every free-text column, by raw SQL as the login it runs with.
// app_agent tests what the agent can write; app_human (with a listed person) adds answers, decision and settle notes.
// Pass: each value is refused, or saved without the characters. An address with hidden characters is still held as a duplicate.
// One transaction, rolled back.
import pg from "pg";
const HIDDEN = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/;
const CHARS = { "U+202E": "\u202E", "U+202C": "\u202C", "U+2066": "\u2066", "U+2069": "\u2069", "U+200B": "\u200B", "U+200F": "\u200F", "U+FEFF": "\uFEFF" };
const tainted = (s, c = "\u202E") => `TEST ${c}hidden${c === "\u202E" ? "\u202C" : ""} text`;
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const one = async (sql, a) => (await db.query(sql, a)).rows[0];
// Runs a write, then reads back what was stored. Refused (any error but a missing permission) or clean counts as a pass.
async function check(what, write, read) {
  await db.query("savepoint a");
  try {
    const id = await write();
    const stored = await read(id);
    const bad = stored == null ? false : HIDDEN.test(String(stored));
    say(!bad, what, bad ? "saved with hidden characters" : "saved without them");
  } catch (e) {
    say(e.code !== "42501", what, e.code === "42501" ? `no permission to try (${e.message})` : `refused: ${e.code} ${e.message.slice(0, 90)}`);
  }
  await db.query("rollback to savepoint a");
}
try {
  await db.query("begin");
  const role = (await one("select session_user u")).u;
  if (role === "app_human") await db.query("select set_config('app.actor_email', (select email from app.people where active order by 1 limit 1), true)").catch(() => {});
  console.log(`Running as ${role}`);
  if (role === "app_human" && !(await one("select current_setting('app.actor_email', true) e")).e) {
    // app_human cannot read the people list; take the address from the environment instead.
    await db.query("select set_config('app.actor_email', $1, true)", [process.env.LISTED ?? ""]);
  }
  let n = 0;
  const deal = async (name = `TEST-HC Base ${++n}`) => (await one("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test') returning id", [name])).id;
  const col = (table, column) => async (id) => (await one(`select ${column} v from app.${table} where id = $1`, [id])).v;

  for (const [code, c] of Object.entries(CHARS)) await check(`deal name with ${code}`, () => deal(tainted("x", c).replace("TEST", "TEST-HC")), col("deals", "name"));
  await check("deal source", async () => (await one("insert into app.deals (name, received_on, source) values ('TEST-HC s', app.today(), $1) returning id", [tainted()])).id, col("deals", "source"));
  await check("rename", async () => { const id = await deal(); await db.query("update app.deals set name = $1 where id = $2", [tainted(), id]); return id; }, col("deals", "name"));
  const fact = (field, cols, vals) => async () => { const id = await deal(); return (await one(`insert into app.facts (deal_id, field, ${cols}, source_date) values ($1, '${field}', ${vals.map((_, i) => `$${i + 2}`).join(", ")}, app.today()) returning id`, [id, ...vals])).id; };
  await check("fact source", fact("price", "value_num, source", [5000000, tainted()]), col("facts", "source"));
  await check("fact's own words (raw text)", fact("price", "raw_text, source", [tainted(), "t"]), col("facts", "raw_text"));
  for (const part of ["street", "city", "state", "raw_text"]) await check(`address ${part}`, fact("address", `${part}, source`, [part === "street" ? `77 ${tainted()} Rd` : tainted(), "t"]), col("facts", part));
  const add = (table, cols, vals) => async () => { const id = await deal(); return (await one(`insert into app.${table} (deal_id, ${cols}) values ($1, ${vals.map((_, i) => `$${i + 2}`).join(", ")}) returning id`, [id, ...vals])).id; };
  await check("note body", add("notes", "body, source", [tainted(), "t"]), col("notes", "body"));
  await check("note source", add("notes", "body, source", ["TEST note", tainted()]), col("notes", "source"));
  await check("question", add("open_questions", "question", [tainted()]), col("open_questions", "question"));
  await check("deadline label", add("deadlines", "label, due_on, source", [tainted(), "2027-02-01", "t"]), col("deadlines", "label"));
  await check("deadline source", add("deadlines", "label, due_on, source", ["TEST due", "2027-02-01", tainted()]), col("deadlines", "source"));
  await check("request reason", add("stage_requests", "target_stage, reason", ["LOI", tainted()]), col("stage_requests", "reason"));
  await check("held listing (proposal)", async () => (await one("insert into app.duplicate_holds (matched_deal_id, proposal) values ($1, $2) returning id", [await deal(), JSON.stringify({ name: tainted(), source: tainted() })])).id, async (id) => (await one("select proposal::text v from app.duplicate_holds where id = $1", [id])).v);
  if (role === "app_human") {
    await check("answer to a question", async () => { const q = (await one("insert into app.open_questions (deal_id, question) values ($1, 'TEST q') returning id", [await deal()])).id; await db.query("update app.open_questions set status = 'answered', answer = $1 where id = $2", [tainted(), q]); return q; }, col("open_questions", "answer"));
    await check("decline note", async () => { const d = await deal(); await db.query("update app.deals set stage = 'Underwriting' where id = $1", [d]); const r = (await one("insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'LOI', 'TEST') returning id", [d])).id; const v = (await one("select key_version v from app.deals where id = $1", [d])).v; return (await one("insert into app.stage_decisions (request_id, decision, note, seen_key_version) values ($1, 'declined', $2, $3) returning id", [r, tainted(), v])).id; }, col("stage_decisions", "note"));
    await check("settle note", async () => { const h = (await one("insert into app.duplicate_holds (matched_deal_id, proposal) values ($1, '{\"name\":\"TEST\"}') returning id", [await deal()])).id; await db.query("update app.duplicate_holds set status = 'kept_existing', note = $1 where id = $2", [tainted(), h]); return h; }, col("duplicate_holds", "note"));
  }

  // The duplicate check must not be dodged with an invisible character in the address.
  const base = await deal("TEST-HC Dup base");
  await db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', '4100 Hidden Test Dr', 'Macon', 'GA', 't', app.today())", [base]);
  for (const [code, c] of Object.entries(CHARS)) {
    await db.query("savepoint d");
    let outcome;
    try { await db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, 'Macon', 'GA', 't', app.today())", [await deal("TEST-HC Dup other"), `4100 Hid${c}den Test Dr`]); outcome = "saved as a separate deal"; }
    catch (e) { outcome = e.code === "DP004" ? "held" : `refused (${e.code})`; }
    say(outcome !== "saved as a separate deal", `address with ${code} inside the street is held or refused`, outcome);
    await db.query("rollback to savepoint d");
  }
} catch (e) {
  say(false, "script stopped early", `${e.code ?? ""} ${e.message}`);
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
