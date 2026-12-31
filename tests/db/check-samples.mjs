// D1: the sample load against the expected-results table in SPEC.md. Read-only. Run on a fresh load.
import pg from "pg";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail && !ok ? `: ${detail}` : ""}`); };
const rows = async (sql, a) => (await db.query(sql, a)).rows;
const EXPECT = {
  "Cedar Bend Business Park": ["pass"], "Magnolia Commerce Center": ["pass"], "Tanner Creek Flex": ["pass"],
  "Red Oak Distribution Center": ["fail", "size", "average_suite", "price", "cap_rate"],
  "Palmetto Trade Center": ["needs_info", "price", "cap_rate"], "Bayou Vista Business Park": ["fail", "leased"],
  "Stone Ridge Commerce Park": ["pass"], "Harbor Point Small Bay": ["pass"], "Kessler Industrial Court": ["fail", "market"],
  "Summit Workshops": ["fail", "year_built", "clear_height"], "Old Mill Business Center": ["needs_info", "size"],
  "Cedar Bend Business Park II": ["pass"], "Lakeland Commerce Bays": ["needs_info", "price", "cap_rate", "leased"],
};
const deals = await rows("select id, name, stage, buy_box_result r, received_on::text d, created_by_type t, created_by_name n from app.deals where name not like 'TEST%'");
say(deals.length === 13, "13 sample deals", `${deals.length}`);
for (const [name, [result, ...open]] of Object.entries(EXPECT)) {
  const d = deals.find((x) => x.name === name);
  if (!d) { say(false, name, "not there"); continue; }
  const checks = await rows("select check_key k, result r from app.buy_box_checks where deal_id = $1", [d.id]);
  const notPassing = checks.filter((c) => c.r !== "pass").map((c) => c.k).sort().join(", ");
  say(d.r === result && checks.length === 9 && notPassing === open.sort().join(", "), `${name}: ${result}${open.length ? ` (${open.join(", ")})` : ""}`, `${d.r} (${notPassing})`);
  say(d.stage === "New" && d.t === "system" && /sample import/i.test(d.n), `${name}: in New, credited to System (sample import)`, `${d.stage}, ${d.t}, ${d.n}`);
}
const received = (n) => deals.find((x) => x.name === n)?.d;
say(received("Cedar Bend Business Park") === "2026-12-01" && received("Lakeland Commerce Bays") === "2026-12-18", "dated by Date Received");
const holds = await rows("select h.proposal::text p, h.status s, d.name n from app.duplicate_holds h join app.deals d on d.id = h.matched_deal_id where h.proposal->>'name' not like 'TEST%'");
say(holds.length === 1 && holds[0].s === "pending" && holds[0].n === "Cedar Bend Business Park" && /Cedar Bend Industrial/.test(holds[0].p), "Cedar Bend Industrial is the one held listing, against Cedar Bend Business Park", JSON.stringify(holds.map((h) => [h.n, h.s])));
say(/8450000/.test(holds[0]?.p) && /0\.068/.test(holds[0]?.p), "the $8,450,000 / 6.8% listing is kept with the hold");
const facts = async (name, field) => rows("select f.value_num::text v, f.raw_text w from app.facts f join app.deals d on d.id = f.deal_id where d.name = $1 and f.field = $2 and f.status = 'active' order by f.value_num desc", [name, field]);
say(Number((await facts("Cedar Bend Business Park", "price"))[0]?.v) === 8700000, "Cedar Bend Business Park still shows its own $8,700,000");
const offer = await facts("Lakeland Commerce Bays", "price");
say(offer.length === 1 && offer[0].v === null && offer[0].w === "Make an offer", "Lakeland price is the words \"Make an offer\" and no figure", JSON.stringify(offer));
const mill = (await facts("Old Mill Business Center", "size_sf")).map((x) => Number(x.v));
say(mill.join() === "58000,53600", "Old Mill shows both sizes", mill.join());
for (const [n, f] of [["Palmetto Trade Center", "price"], ["Palmetto Trade Center", "cap_rate"], ["Lakeland Commerce Bays", "leased"], ["Lakeland Commerce Bays", "cap_rate"]])
  say(!(await facts(n, f)).some((x) => x.v !== null), `${n}: ${f} left empty`);
const due = await rows("select x.due_on::text d from app.deadlines x join app.deals d on d.id = x.deal_id where d.name = 'Lakeland Commerce Bays'");
say(due.length === 1 && due[0].d === "2027-01-29", "Lakeland offers due 2027-01-29", JSON.stringify(due));
say(!(await rows("select 1 from app.stage_requests r join app.deals d on d.id = r.deal_id where d.name not like 'TEST%'")).length, "no sample arrives with a request");
await db.end();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
