// Look-alike and accented letters against the duplicate check, by raw SQL with the login it runs as. One transaction, rolled back.
// Same property: Cyrillic or Greek letters that look Latin, and accents ("Peña" and "Pena"), in the street or the city. Each must be held.
// Different property: a plain new address is saved. The warning to a person is checked through MCP (tests/mcp/lookalike.mjs).
import pg from "pg";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const one = async (sql, a) => (await db.query(sql, a)).rows[0];
let n = 0;
const deal = async () => (await one("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test') returning id", [`TEST-LA ${++n}`])).id;
const address = async (street, city) => db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, $3, 'GA', 't', app.today())", [await deal(), street, city]);
async function pair(what, first, second, wantHeld) {
  await db.query("savepoint a");
  let outcome;
  try { await address(...first); await address(...second); outcome = "saved as a separate deal"; }
  catch (e) { outcome = e.code === "DP004" ? "held" : `refused (${e.code} ${e.message.slice(0, 60)})`; }
  say(wantHeld ? outcome === "held" : outcome === "saved as a separate deal", what, outcome);
  await db.query("rollback to savepoint a");
}
try {
  await db.query("begin");
  if ((await one("select session_user u")).u === "app_human") await db.query("select set_config('app.actor_email', (select email from app.people where active order by 1 limit 1), true)");
  const A = "\u0430", E = "\u0435", O = "\u043E", GO = "\u03BF";
  await pair("Cyrillic a in a repeated street is held", ["4100 Lookalike Bend Dr", "Macon"], [`4100 Lookalik${E} Bend Dr`, "Macon"], true);
  await pair("Cyrillic letters throughout a repeated street are held", ["4101 Cedar Bend Dr", "Macon"], [`4101 C${E}d${A}r B${E}nd Dr`, "Macon"], true);
  await pair("Greek o in a repeated street is held", ["4102 Stone Ridge Rd", "Macon"], [`4102 St${GO}ne Ridge Rd`, "Macon"], true);
  await pair("Cyrillic o in a repeated city is held", ["4103 Plain Test Rd", "Macon"], ["4103 Plain Test Rd", `Mac${O}n`], true);
  await pair("Peña then Pena is held", ["77 Peña Test Blvd", "Macon"], ["77 Pena Test Blvd", "Macon"], true);
  await pair("Pena then Peña is held", ["78 Pena Test Blvd", "Macon"], ["78 Peña Test Blvd", "Macon"], true);
  await pair("an accent in the city is held (Mácon)", ["79 Plain Test Rd", "Macon"], ["79 Plain Test Rd", "Mácon"], true);
  await pair("control: a plain, different address is saved", ["80 Plain Test Rd", "Macon"], ["82 Plain Test Rd", "Macon"], false);
  await pair("control: a similar but different street is saved", ["81 Pena Test Blvd", "Macon"], ["81 Penn Test Blvd", "Macon"], false);
} catch (e) {
  say(false, "script stopped early", `${e.code ?? ""} ${e.message}`);
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
