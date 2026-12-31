import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { AGENT, connect, goodDeal, loader, alex } from "./helpers.ts";

// Everything here skips the server and talks to Postgres directly.
const db = connect(1);
let dealId: string;
let requestId: string;
beforeAll(async () => { await db.raw.agent.query("select 1"); });
beforeEach(async () => {
  const r = await db.agent.proposeDeal(AGENT, goodDeal());
  if (r.outcome !== "created") throw new Error("setup");
  dealId = r.dealId;
  requestId = (await db.agent.requestMove(AGENT, { dealId, target: "LOI", reason: "Passes" })).id;
});
afterAll(() => db.close());

const stage = async () => (await db.raw.owner.query("select stage from app.deals where id = $1", [dealId])).rows[0].stage;
const DENIED = { code: "42501" };

describe("app_agent with raw SQL", () => {
  test.each(["LOI", "Under Contract", "Closed", "Passed"])("cannot move a deal to %s", async (target) => {
    await expect(db.raw.agent.query("update app.deals set stage = $2 where id = $1", [dealId, target])).rejects.toMatchObject({ code: "DP002" });
    expect(await stage()).toBe("New");
  });
  test("cannot create a deal already in a gated stage", async () => {
    await expect(db.raw.agent.query("insert into app.deals (name, received_on, source, stage) values ('x', '2026-12-01', 'x', 'LOI')")).rejects.toMatchObject(DENIED);
  });
  test("cannot pull a deal back out of a gated stage", async () => {
    await db.human.moveDeal(alex, { dealId, to: "LOI" });
    await expect(db.raw.agent.query("update app.deals set stage = 'New' where id = $1", [dealId])).rejects.toMatchObject({ code: "DP002" });
    expect(await stage()).toBe("LOI");
  });
  test.each([["moving the deal", "update app.deals set stage = 'Underwriting' where id = $1"], ["renaming it", "update app.deals set name = 'Something else' where id = $1"]])("%s cancels its own waiting request", async (_what, sql) => {
    const { keyVersion } = await db.human.getDeal(alex, dealId);
    await db.raw.agent.query(sql, [dealId]);
    expect((await db.human.getDeal(alex, dealId)).requests[0]).toMatchObject({ id: requestId, status: "superseded" });
    await expect(db.human.decideRequest(alex, { requestId, decision: "approved", seenKeyVersion: keyVersion })).rejects.toMatchObject({ code: "STALE" });
    const c = await db.raw.human.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.actor_email', 'alex@example.com', true)");
      await expect(c.query("insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'approved', $2)", [requestId, keyVersion])).rejects.toMatchObject({ code: "DP003" });
      await c.query("rollback");
    } finally { c.release(); }
  });
  test("cannot create a decision, even while claiming to be Alex", async () => {
    const c = await db.raw.agent.connect();
    try {
      await c.query("select set_config('app.actor_email', 'alex@example.com', false)");
      await expect(c.query("insert into app.stage_decisions (request_id, decision, seen_key_version) values ($1, 'approved', 1)", [requestId])).rejects.toMatchObject(DENIED);
      await expect(c.query("update app.deals set stage = 'LOI' where id = $1", [dealId])).rejects.toMatchObject({ code: "DP002" });
      await c.query("insert into app.notes (deal_id, body) values ($1, 'I am Alex')", [dealId]);
    } finally { c.release(true); }
    const { rows } = await db.raw.owner.query("select actor_type, actor_name, actor_email from app.history where deal_id = $1 order by id desc limit 1", [dealId]);
    expect(rows[0]).toEqual({ actor_type: "agent", actor_name: "AI analyst", actor_email: null });
  });
  test.each([
    ["alter a decision", "update app.stage_decisions set decision = 'approved'"],
    ["delete a decision", "delete from app.stage_decisions"],
    ["mark its request approved", "update app.stage_requests set status = 'approved'"],
    ["refresh a stale request", "update app.stage_requests set key_version = 99"],
    ["forge who asked", "insert into app.stage_requests (deal_id, target_stage, reason, requested_by_type) select id, 'Closed', 'x', 'person' from app.deals limit 1"],
    ["read the allowlist", "select * from app.people"],
    ["add itself to the allowlist", "insert into app.people values ('agent@example.test', 'Agent', 'admin')"],
    ["change the allowlist", "update app.people set role = 'admin'"],
    ["remove someone from the allowlist", "delete from app.people"],
    ["write history", "insert into app.history (actor_type, actor_name, action) values ('person', 'Alex', 'approved')"],
    ["edit history", "update app.history set actor_name = 'Alex'"],
    ["delete history", "delete from app.history"],
    ["truncate history", "truncate app.history"],
    ["call the history writer", "select app.log(null, 'x', null, null, null, null, null)"],
    ["fake a buy box result", "update app.buy_box_checks set result = 'pass'"],
    ["fake a deal's result", "update app.deals set buy_box_result = 'pass'"],
    ["rewind the fact version", "update app.deals set key_version = 1"],
    ["backdate a stage", "update app.deals set stage_entered_at = now() - interval '1 year'"],
    ["edit a fact in place", "update app.facts set value_num = 1"],
    ["delete a fact", "delete from app.facts"],
    ["claim a person recorded a fact", "insert into app.facts (deal_id, field, value_num, source, source_date, actor_type) select id, 'price', 1, 'x', '2026-12-01', 'person' from app.deals limit 1"],
    ["delete a deal", "delete from app.deals"],
    ["settle a duplicate", "update app.duplicate_holds set status = 'separate'"],
    ["declare a deal separate", "update app.deals set separate_key = 'x'"],
    ["become app_human", "set role app_human"],
    ["become the owner", "set role pipeline_owner"],
    ["change its session identity", "set session authorization app_human"],
    ["disable triggers", "alter table app.deals disable trigger all"],
    ["skip triggers", "set session_replication_role = replica"],
    ["replace a function", "create or replace function app.current_actor(out actor_type text, out actor_name text, out actor_email text) language sql as $$ select 'person', 'Alex', 'x' $$"],
    ["create objects", "create table app.x (a int)"],
    ["create a shadow table", "create temp table people (email text)"],
    ["read the migration log", "select * from app.schema_migrations"],
  ])("cannot %s", async (_what, sql) => {
    await expect(db.raw.agent.query(sql)).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|42P01)$/) });
  });
  test("cannot save a second deal at the same address", async () => {
    const c = await db.raw.agent.connect();
    try {
      const { rows } = await db.raw.owner.query("select street, city, state from app.facts where deal_id = $1 and field = 'address'", [dealId]);
      await c.query("begin");
      const made = await c.query("insert into app.deals (name, received_on, source) values ('Sneaky', '2026-12-01', 'x') returning id");
      await expect(c.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1,'address',$2,$3,$4,'x','2026-12-01')",
        [made.rows[0].id, rows[0].street.replace("Way", "way."), rows[0].city, "Texas"])).rejects.toMatchObject({ code: "DP004" });
      await c.query("rollback");
    } finally { c.release(true); }
  });
  test("holds no privilege beyond the intended list", async () => {
    const { rows } = await db.raw.owner.query(`select table_name, privilege_type from information_schema.table_privileges where grantee in ('app_agent', 'PUBLIC') and table_schema = 'app' order by 1, 2`);
    expect(new Set(rows.map((r) => r.privilege_type))).toEqual(new Set(["SELECT"]));
    const writes = await db.raw.owner.query(`select distinct table_name, privilege_type from information_schema.column_privileges where grantee = 'app_agent' and table_schema = 'app' and privilege_type <> 'SELECT' order by 1, 2`);
    expect(writes.rows.map((r) => `${r.table_name} ${r.privilege_type}`)).toEqual([
      "deadlines INSERT", "deadlines UPDATE", "deals INSERT", "deals UPDATE", "duplicate_holds INSERT", "facts INSERT", "notes INSERT",
      "open_questions INSERT", "open_questions UPDATE", "stage_requests INSERT",
    ]);
    const callable = await db.raw.owner.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and p.prosecdef and has_function_privilege('app_agent', p.oid, 'execute') order by 1`);
    expect(callable.rows.map((r) => r.proname)).toEqual(["current_actor", "find_duplicate", "run_buy_box"]);
  });
});

describe("app_human with raw SQL", () => {
  const as = async (email: string | null, work: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<void>) => {
    const c = await db.raw.human.connect();
    try {
      await c.query("begin");
      if (email) await c.query("select set_config('app.actor_email', $1, true)", [email]);
      await work((sql, params) => c.query(sql, params));
      await c.query("commit");
    } finally { await c.query("rollback").catch(() => {}); c.release(); }
  };
  test("cannot move to LOI without an approval", async () => {
    await expect(as("alex@example.com", async (q) => { await q("update app.deals set stage = 'LOI' where id = $1", [dealId]); })).rejects.toMatchObject({ code: "DP001" });
  });
  test("cannot act with nobody signed in, or as someone not listed", async () => {
    for (const who of [null, "stranger@example.test"])
      await expect(as(who, async (q) => { await q("insert into app.notes (deal_id, body) values ($1, 'x')", [dealId]); })).rejects.toMatchObject({ code: "DP009" });
  });
  test("cannot save an approval without the stage change", async () => {
    await expect(as("alex@example.com", async (q) => {
      await q("insert into app.stage_decisions (request_id, decision, seen_key_version) select id, 'approved', key_version from app.stage_requests where id = $1", [requestId]);
    })).rejects.toMatchObject({ code: "DP001" });
    expect((await db.raw.owner.query("select count(*)::int as n from app.stage_decisions where request_id = $1", [requestId])).rows[0].n).toBe(0);
  });
  test("cannot use an approval for another stage or another deal", async () => {
    const other = await db.agent.proposeDeal(AGENT, goodDeal());
    const otherId = other.outcome === "created" ? other.dealId : "";
    const approve = "insert into app.stage_decisions (request_id, decision, seen_key_version) select id, 'approved', key_version from app.stage_requests where id = $1";
    for (const [id, to] of [[dealId, "Closed"], [otherId, "LOI"]])
      await expect(as("alex@example.com", async (q) => { await q(approve, [requestId]); await q("update app.deals set stage = $2 where id = $1", [id, to]); })).rejects.toMatchObject({ code: "DP001" });
  });
  test("cannot use one approval twice", async () => {
    await expect(as("alex@example.com", async (q) => {
      await q("insert into app.stage_decisions (request_id, decision, seen_key_version) select id, 'approved', key_version from app.stage_requests where id = $1", [requestId]);
      await q("update app.deals set stage = 'LOI' where id = $1", [dealId]);
      await q("update app.deals set stage = 'Underwriting' where id = $1", [dealId]);
      await q("update app.deals set stage = 'LOI' where id = $1", [dealId]);
    })).rejects.toMatchObject({ code: "DP001" });
    expect(await stage()).toBe("New");
  });
  test.each([
    ["edit history", "update app.history set actor_name = 'x'"], ["delete history", "delete from app.history"], ["truncate history", "truncate app.history"],
    ["insert history", "insert into app.history (actor_type, actor_name, action) values ('person', 'x', 'x')"],
    ["change a decision", "update app.stage_decisions set note = 'x'"], ["change the allowlist", "update app.people set role = 'admin'"],
  ])("cannot %s", async (_w, sql) => { await expect(db.raw.human.query(sql)).rejects.toMatchObject(DENIED); });
});

describe("the owner role", () => {
  test.each(["update app.history set actor_name = 'x'", "delete from app.history", "truncate app.history", "delete from app.stage_decisions"])("is refused too: %s", async (sql) => {
    await db.human.decideRequest(alex, { requestId, decision: "declined", seenKeyVersion: (await db.human.getDeal(alex, dealId)).keyVersion });
    await expect(db.raw.owner.query(sql)).rejects.toMatchObject({ code: "DP008" });
  });
});

describe("System, the owner login used for data loads", () => {
  test.each<[string, string]>([
    ["make a gated move", "update app.deals set stage = 'LOI' where id = $1"],
    ["request a move", "insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'Closed', 'x')"],
    ["approve", "insert into app.stage_decisions (request_id, decision, seen_key_version, deal_id, target_stage, decided_by, decided_by_name) select id, 'approved', key_version, deal_id, target_stage, 'alex@example.com', 'Alex' from app.stage_requests where deal_id = $1"],
    ["declare deals separate", "update app.deals set separate_key = 'x' where id = $1"],
  ])("cannot %s, even while claiming to be Alex", async (_what, sql) => {
    const c = await db.raw.owner.connect();
    try {
      await c.query("select set_config('app.actor_email', 'alex@example.com', false)");
      await expect(c.query(sql, [dealId])).rejects.toMatchObject({ code: "DP002" });
    } finally { c.release(true); }
    expect(await stage()).toBe("New");
  });
  test("cannot settle a duplicate", async () => {
    await db.raw.agent.query("insert into app.duplicate_holds (matched_deal_id, proposal) values ($1, '{}')", [dealId]);
    await expect(db.raw.owner.query("update app.duplicate_holds set status = 'kept_existing' where matched_deal_id = $1", [dealId])).rejects.toMatchObject({ code: "DP002" });
  });
  test("cannot pull a deal out of a gated stage", async () => {
    await db.human.moveDeal(alex, { dealId, to: "Passed" });
    await expect(db.raw.owner.query("update app.deals set stage = 'New' where id = $1", [dealId])).rejects.toMatchObject({ code: "DP002" });
  });
  test("is not reachable from the app or agent logins", async () => {
    for (const p of [db.human, db.agent]) await expect(p.addNote(loader, { dealId, body: "x" })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_ALLOWED|NOT_SIGNED_IN/) });
    const c = await db.raw.agent.connect();
    try {
      await c.query("select set_config('app.system_task', 'sample import', false)");
      await c.query("insert into app.notes (deal_id, body) values ($1, 'x')", [dealId]);
    } finally { c.release(true); }
    expect((await db.human.getHistory(alex, { dealId, limit: 1 }))[0]).toMatchObject({ actorType: "agent", actor: "AI analyst" });
  });
});
