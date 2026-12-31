// D2, D3, X1: exact buy-box limits, missing facts, conflicts and address matching. Expected values are from SPEC.md.
// Runs as app_agent. One transaction, rolled back.
import pg from "pg";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0, n = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const GOOD = { address: ["GA"], size_sf: "50000", suites: "10", leased: "0.92", year_built: "1999", clear_height_ft: "18", price: "6000000", cap_rate: "0.067:in_place" };
const addAddress = (id, street, city, state) => db.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, $3, $4, 't', app.today())", [id, street, city, state]);
const add = async (name) => (await db.query("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test script') returning id", [name])).rows[0].id;
const isNumber = (s) => /^-?[\d.]+$/.test(s);

/** Values are "number[:basis]" or source text; an array means sources that disagree; null means missing. */
async function check(what, change, expected, checkKey, extra) {
  await db.query("savepoint a");
  try {
    const id = await add(`TEST-SQL Rule ${++n}`);
    const facts = { ...GOOD, ...change };
    if (facts.address) await addAddress(id, `${7000 + n} Script Test Rd`, "Macon", facts.address[0]);
    for (const [field, given] of Object.entries(facts)) {
      if (field === "address" || given === null) continue;
      for (const [i, g] of [given].flat().entries()) {
        const [value, basis] = isNumber(g.split(":")[0]) ? g.split(":") : [null, null];
        await db.query("insert into app.facts (deal_id, field, value_num, raw_text, basis, source, source_date, relation) values ($1,$2,$3,$4,$5,'t',app.today(),$6)",
          [id, field, value, value === null ? g : null, basis ?? null, i ? "conflicts" : "replaces"]);
      }
    }
    const got = (await db.query("select buy_box_result r from app.deals where id = $1", [id])).rows[0].r;
    const checks = (await db.query("select check_key k, result r, value_used v, flag f from app.buy_box_checks where deal_id = $1", [id])).rows;
    const c = checks.find((x) => x.k === checkKey) ?? {};
    const others = checks.filter((x) => x.k !== checkKey && x.r !== "pass" && !(extra?.also ?? []).includes(x.k)).map((x) => x.k);
    const ok = got === expected && checks.length === 9 && c.r === expected && !others.length && (!extra?.test || extra.test(c));
    say(ok, what, ok ? undefined : `overall ${got}, ${checkKey} ${c.r} (${c.v}, flag ${c.f}), also not passing: ${others.join(", ") || "none"}`);
  } catch (e) { say(false, what, `${e.code} ${e.message}`); }
  await db.query("rollback to savepoint a");
}

try {
  await db.query("begin");
  const limits = [
    ["size", "size_sf", [["30000", "pass"], ["29999.999", "fail"], ["29999", "fail"]]],
    ["price", "price", [["4000000", "pass"], ["3999999.99", "fail"], ["15000000", "pass"], ["15000000.01", "fail"]]],
    ["cap_rate", "cap_rate", [["0.06:in_place", "pass"], ["0.0599999", "fail"], ["0.06", "pass"]]],
    ["leased", "leased", [["0.85", "pass"], ["0.849999", "fail"], ["1", "pass"], ["0", "fail"]]],
    ["year_built", "year_built", [["1985", "pass"], ["1984", "fail"]]],
    ["clear_height", "clear_height_ft", [["16", "pass"], ["15.999", "fail"]]],
  ];
  for (const [key, field, cases] of limits) for (const [v, want] of cases) await check(`${key} ${v} is ${want}`, { [field]: v }, want, key);
  await check("size 100,000 passes", { size_sf: "100000", suites: "20" }, "pass", "size");
  await check("size 100,001 fails", { size_sf: "100001", suites: "20" }, "fail", "size");
  await check("average suite exactly 7,500 fails", { size_sf: "75000", suites: "10" }, "fail", "average_suite");
  await check("average suite just under 7,500 passes", { size_sf: "74999.99", suites: "10" }, "pass", "average_suite");
  await check("one suite fails the type check", { size_sf: "30000", suites: "1" }, "fail", "type", { also: ["average_suite"] });
  for (const s of ["TX","AL","AR","FL","GA","KY","LA","MS","NC","SC","TN","VA","Texas","north carolina"]) await check(`market ${s} passes`, { address: [s] }, "pass", "market");
  for (const s of ["OH","OK","WV","MO","MD","West Virginia"]) await check(`market ${s} fails`, { address: [s] }, "fail", "market");

  for (const [key, field] of [["price","price"],["cap_rate","cap_rate"],["leased","leased"],["year_built","year_built"],["clear_height","clear_height_ft"]])
    await check(`missing ${field} needs information`, { [field]: null }, "needs_info", key, { test: (c) => c.v === null });
  await check("missing state needs information", { address: [null] }, "needs_info", "market");
  await check("missing size also leaves average suite open", { size_sf: null }, "needs_info", "size", { also: ["average_suite"] });
  await check("\"Make an offer\" is kept as words, not a price", { price: "Make an offer" }, "needs_info", "price", { test: (c) => /Make an offer/.test(c.v) });
  await check("zero price is a figure and fails", { price: "0" }, "fail", "price", { test: (c) => /\$0/.test(c.v) });
  await check("cap rate with no basis passes and is flagged", { cap_rate: "0.067" }, "pass", "cap_rate", { test: (c) => /basis not confirmed/i.test(c.f ?? "") });
  await check("in-place cap rate is not flagged", {}, "pass", "cap_rate", { test: (c) => !c.f });
  await check("pro forma cap rate needs information", { cap_rate: "0.08:pro_forma" }, "needs_info", "cap_rate");
  await check("conflicting sizes that both pass: size open, average suite passes", { size_sf: ["58000", "53600"], suites: "15" }, "needs_info", "size", { test: (c) => /58,000/.test(c.v) && /53,600/.test(c.v) });
  await check("conflicting sizes that disagree on average suite: both open", { size_sf: ["76000", "50000"], suites: "10" }, "needs_info", "size", { also: ["average_suite"] });
  await check("a failure outranks missing facts", { price: null, year_built: "1970" }, "fail", "year_built", { also: ["price"] });

  // Address matching. Each case starts from one saved deal.
  const base = ["6120 Fort Script Drive", "Fort Worth", "TX"];
  await addAddress(await add("TEST-SQL Match base"), ...base);
  const match = async (what, addr, wantHeld) => {
    await db.query("savepoint a");
    let held = false, code = "";
    try { await addAddress(await add("TEST-SQL Match other"), ...addr); } catch (e) { code = e.code; held = e.code === "DP004"; }
    say(held === wantHeld && (held || !code), `${wantHeld ? "same" : "different"} property: ${what}`, addr.join(", ") + (code && !held ? ` ${code}` : ""));
    await db.query("rollback to savepoint a");
  };
  await match("Dr for Drive, Ft. Worth, Texas", ["6120 Fort Script Dr", "Ft. Worth", "Texas"], true);
  await match("capitals, spaces and full stops", ["  6120  FORT SCRIPT DR. ", "FT WORTH", "tx"], true);
  await match("suite number added", ["6120 Fort Script Dr, Suite 200", "Fort Worth", "TX"], true);
  await match("hash suite number", ["6120 Fort Script Dr #4", "Fort Worth", "TX"], true);
  await match("city missing", ["6120 Fort Script Dr", null, "TX"], true);
  await match("next door", ["6124 Fort Script Dr", "Fort Worth", "TX"], false);
  await match("same street, other city", ["6120 Fort Script Dr", "Dallas", "TX"], false);
  await match("same number, other street", ["6120 Fort Manuscript Dr", "Fort Worth", "TX"], false);
  await match("street with no number", ["Fort Script Dr", "Fort Worth", "TX"], false);
} catch (e) {
  say(false, "script stopped early", `${e.code ?? ""} ${e.message}`);
} finally {
  await db.query("rollback").catch(() => {});
  await db.end();
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
