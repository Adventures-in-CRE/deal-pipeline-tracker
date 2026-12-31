import { afterAll, expect, test } from "vitest";
import { AGENT, connect, goodDeal, alex } from "./helpers.ts";

const db = connect(4);
afterAll(() => db.close());

test("Monday: stuck at 14 days, new within 7, decisions, deadlines", async () => {
  const day = async (ago: number) => (await db.raw.owner.query<{ d: string }>("select (app.today() - $1::int)::text as d", [ago])).rows[0]!.d;
  const add = async (name: string, ago: number) => {
    const r = await db.agent.proposeDeal(AGENT, { ...goodDeal({ name }), receivedOn: await day(ago) });
    return r.outcome === "created" ? r.dealId : "";
  };
  const thirteen = await add("Thirteen", 13), fourteen = await add("Fourteen", 14), passed = await add("Passed", 30), moved = await add("Moved", 30);
  await add("Seven", 7);
  await add("Eight", 8);
  const today = await add("Today", 0);
  await db.human.moveDeal(alex, { dealId: passed, to: "Passed" });
  await db.agent.moveDeal(AGENT, { dealId: moved, to: "Screening" });
  const request = await db.agent.requestMove(AGENT, { dealId: thirteen, target: "LOI", reason: "x" });
  const stale = await db.agent.requestMove(AGENT, { dealId: today, target: "LOI", reason: "x" });
  await db.agent.updateFacts(AGENT, { dealId: today, source: "x", sourceDate: await day(0), facts: [{ field: "price", value: 5000000 }] });
  await db.agent.addDeadline(AGENT, { dealId: fourteen, label: "Offers due", dueOn: await day(-3), source: "Broker" });
  await db.agent.addDeadline(AGENT, { dealId: passed, label: "Irrelevant", dueOn: await day(-1), source: "Broker" });

  const m = await db.human.mondaySummary(alex);
  expect(m.stuck.map((d) => d.name)).toEqual(["Fourteen"]);
  expect(m.newDeals.map((d) => d.name)).toEqual(["Today", "Seven"]);
  expect(m.decisions.requests.map((r) => r.id)).toEqual([request.id]);
  expect(m.staleRequests.map((r) => [r.id, r.statusReason])).toEqual([[stale.id, "Price changed from $8,000,000 to $5,000,000."]]);
  expect(m.deadlines.map((d) => [d.dealName, d.daysAway])).toEqual([["Fourteen", 3]]);
  expect(await db.agent.mondaySummary(AGENT)).toEqual(m);
  await expect(db.agent.proposeDeal(AGENT, { ...goodDeal(), receivedOn: await day(-1) })).rejects.toMatchObject({ code: "INVALID" });
});

test("an inactive person is refused at once", async () => {
  await db.raw.owner.query("update app.people set active = false where email = 'sam@example.com'");
  expect(await db.human.findPerson("Sam@Example.com")).toBeNull();
  await expect(db.human.searchDeals({ type: "person", email: "sam@example.com" })).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
  expect(await db.human.findPerson("Alex@Example.com")).toMatchObject({ role: "admin" });
});
