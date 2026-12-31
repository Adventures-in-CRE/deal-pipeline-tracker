import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { importSamples } from "../src/index.ts";
import { connect, loader, samples, alex } from "./helpers.ts";

const db = connect(0);
let results: Awaited<ReturnType<typeof importSamples>>;
beforeAll(async () => { results = await importSamples(db.owner, loader, await samples()); });
afterAll(() => db.close());

// The table in docs/SPEC.md: overall result, then exactly the checks that did not pass.
const EXPECTED: [string, "pass" | "fail" | "needs_info", string[]][] = [
  ["Cedar Bend Business Park", "pass", []],
  ["Magnolia Commerce Center", "pass", []],
  ["Tanner Creek Flex", "pass", []],
  ["Red Oak Distribution Center", "fail", ["Size", "Average suite", "Price", "Cap rate"]],
  ["Palmetto Trade Center", "needs_info", ["Price", "Cap rate"]],
  ["Bayou Vista Business Park", "fail", ["Leased"]],
  ["Stone Ridge Commerce Park", "pass", []],
  ["Harbor Point Small Bay", "pass", []],
  ["Kessler Industrial Court", "fail", ["Market"]],
  ["Summit Workshops", "fail", ["Year built", "Clear height"]],
  ["Old Mill Business Center", "needs_info", ["Size"]],
  ["Cedar Bend Business Park II", "pass", []],
  ["Lakeland Commerce Bays", "needs_info", ["Price", "Cap rate", "Leased"]],
];
const find = async (name: string) => {
  const deal = (await db.human.searchDeals(alex, { text: name })).find((d) => d.name === name);
  if (!deal) throw new Error(`${name} missing`);
  return db.human.getDeal(alex, deal.id);
};

describe("sample deals match the spec table", () => {
  test.each(EXPECTED)("%s: %s", async (name, result, issues) => {
    const deal = await find(name);
    expect(deal.buyBox).toBe(result);
    expect(deal.issues.map((i) => i.label)).toEqual(issues);
    expect(new Set(deal.issues.map((i) => i.result))).toEqual(new Set(issues.length ? [result] : []));
    expect(deal.checks).toHaveLength(9);
    expect(deal.stage).toBe("New");
  });

  test("only the thirteen distinct deals were saved", async () => {
    expect((await db.human.searchDeals(alex)).map((d) => d.name).sort()).toEqual(EXPECTED.map(([n]) => n).sort());
  });

  test("Cedar Bend Industrial is held, with its lower price visible as a proposed update", async () => {
    expect(results.find((r) => r.name === "Cedar Bend Industrial")?.result).toMatchObject({ outcome: "held", matchedDealName: "Cedar Bend Business Park" });
    const original = await find("Cedar Bend Business Park");
    expect(original.facts).toMatchObject({ price: "$8,700,000", cap_rate: "6.6%" });
    expect(original.duplicates).toHaveLength(1);
    expect(original.duplicates[0]).toMatchObject({ name: "Cedar Bend Industrial", status: "pending", source: "Listing site", notes: "Price reduced." });
    expect(original.duplicates[0]!.facts.filter((f) => f.differs).map((f) => [f.field, f.shown, f.current])).toEqual([
      ["price", "$8,450,000", "$8,700,000"], ["cap_rate", "6.8%", "6.6%"],
    ]);
  });

  test("Cedar Bend Business Park II is related, not a duplicate", async () => {
    const two = await find("Cedar Bend Business Park II");
    expect(two.duplicates).toEqual([]);
    expect(two.related.map((r) => [r.name, r.why])).toEqual([["Cedar Bend Business Park", "Same street"]]);
  });

  test("Old Mill keeps both sizes with their sources", async () => {
    const deal = await find("Old Mill Business Center");
    expect(deal.factValues.filter((f) => f.field === "size_sf").map((f) => [f.shown, f.source, f.active]).sort()).toEqual([
      ["53,600 SF", "Rent roll, broker email", true], ["58,000 SF", "Flyer, broker email", true],
    ]);
    expect(deal.questions.map((q) => q.question)).toContain("Which is right for size: 58,000 SF (Flyer, broker email) or 53,600 SF (Rent roll, broker email)?");
  });

  test("Lakeland keeps 'Make an offer' as words and shows the January 29 deadline", async () => {
    const deal = await find("Lakeland Commerce Bays");
    expect(deal.factValues.find((f) => f.field === "price")).toMatchObject({ value: null, text: "Make an offer" });
    expect(deal.facts.leased).toBeUndefined();
    expect(deal.deadlines).toMatchObject([{ label: "Offers due", dueOn: "2027-01-29", status: "open" }]);
    expect((await db.human.mondaySummary(alex)).deadlines.map((d) => [d.dealName, d.dueOn])).toEqual([["Lakeland Commerce Bays", "2027-01-29"]]);
  });

  test("every sample cap rate is flagged because its basis is not stated", async () => {
    for (const d of await db.human.searchDeals(alex)) expect(d.flags).toEqual(d.facts.cap_rate ? ["Basis not confirmed"] : []);
  });

  test("history credits the import to System, never a person or the agent", async () => {
    const { rows } = await db.raw.owner.query("select distinct actor_type, actor_name, actor_email from app.history where deal_id is not null");
    expect(rows).toEqual([{ actor_type: "system", actor_name: "System (sample import)", actor_email: null }]);
    expect((await find("Cedar Bend Business Park")).createdBy).toBe("System (sample import)");
  });

  test("importing again changes nothing", async () => {
    const before = (await db.human.getHistory(alex, { limit: 1 }))[0]!.id;
    const again = await importSamples(db.owner, loader, await samples());
    expect(again.every((r) => r.result === "skipped")).toBe(true);
    expect((await db.human.getHistory(alex, { limit: 1 }))[0]!.id).toBe(before);
  });
});
