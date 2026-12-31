// D2, X7, X3: things that happen at the same moment. Leaves TEST deals behind, so test copy or throwaway database only.
// DATABASE_URL is app_agent. HUMAN_URL (app_human) is optional and adds the approval races.
import pg from "pg";
if (process.env.ACCESS_TEAM_DOMAIN && process.env.APP_ENV !== "test") { console.error("Refusing: this looks like live."); process.exit(2); }
const ROUNDS = 20, run = Date.now().toString(36);
const connect = async (url) => { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; };
const [a, b] = [await connect(process.env.DATABASE_URL), await connect(process.env.HUMAN_URL ?? process.env.DATABASE_URL)];
let failed = 0;
const say = (ok, what, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`); };
const tx = async (c, work, actor = "alex@example.com") => {
  await c.query("begin");
  try { await c.query("select set_config('app.actor_email', $1, true)", [actor]); const r = await work(c); await c.query("commit"); return { ok: true, r }; }
  catch (e) { await c.query("rollback"); return { ok: false, code: e.code }; }
};
const addDeal = (street, name) => async (c) => {
  const id = (await c.query("insert into app.deals (name, received_on, source) values ($1, app.today(), 'Test script') returning id", [name])).rows[0].id;
  await c.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, 'Macon', 'GA', 't', app.today())", [id, street]);
  return id;
};
const tally = {};
let bad = 0, deals = [];
for (let i = 0; i < ROUNDS; i++) {
  const [x, y] = await Promise.all([tx(a, addDeal(`${i + 1} Race ${run} Street`, `TEST-RACE ${run} A${i}`)), tx(b, addDeal(`${i + 1} Race ${run} St.`, `TEST-RACE ${run} B${i}`))]);
  const codes = [x, y].map((r) => (r.ok ? "saved" : r.code)).sort().join("+");
  tally[codes] = (tally[codes] ?? 0) + 1;
  if (codes !== "DP004+saved") bad++;
  deals.push(x.ok ? x.r : y.r);
}
say(!bad, `${ROUNDS} rounds of the same property added twice at once: one saved, one refused`, JSON.stringify(tally));

if (process.env.HUMAN_URL) {
  const c = await connect(process.env.HUMAN_URL);
  const approve = (r, id, v) => async (k) => {
    await k.query("insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'approved', $2)", [r, v]);
    await k.query("update app.deals set stage = 'LOI' where id = $1", [id]);
  };
  const decline = (r, v) => (k) => k.query("insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'declined', $2)", [r, v]);
  const price = (id) => (k) => k.query("insert into app.facts (deal_id, field, value_num, source, source_date) values ($1, 'price', 4444444, 't', app.today())", [id]);
  let wrong = 0; const seen = {};
  for (const [i, id] of deals.entries()) {
    const r = (await a.query("insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'LOI', 'Race') returning id", [id])).rows[0].id;
    const v = (await a.query("select key_version v from app.deals where id = $1", [id])).rows[0].v;
    const kind = ["approve twice", "approve and decline", "approve and price change"][i % 3];
    const [x, y] = await Promise.all([tx(b, approve(r, id, v)), kind === "approve twice" ? tx(c, approve(r, id, v), "sam@example.com") : kind === "approve and decline" ? tx(c, decline(r, v), "sam@example.com") : tx(a, price(id))]);
    const s = (await a.query(`select d.stage, d.key_version kv,
      (select count(*)::int from app.history h where h.deal_id = d.id and h.action = 'stage_changed' and h.new_value = 'LOI') moves,
      (select count(*)::int from app.stage_decisions q where q.deal_id = d.id) decisions from app.deals d where d.id = $1`, [id])).rows[0];
    const result = `${kind}: ${[x, y].map((z) => (z.ok ? "ok" : z.code)).join("/")} -> ${s.stage}`;
    seen[result] = (seen[result] ?? 0) + 1;
    const consistent = (s.stage === "LOI") === x.ok || (kind === "approve twice" && y.ok);
    const single = s.moves === (s.stage === "LOI" ? 1 : 0) && s.decisions <= 1;
    const oneWinner = kind === "approve and price change" ? y.ok : x.ok !== y.ok;
    if (!consistent || !single || !oneWinner) wrong++;
  }
  say(!wrong, "racing decisions: one winner, one move, never both", JSON.stringify(seen));
  await c.end();
}
await a.end(); await b.end();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exitCode = failed ? 1 : 0;
