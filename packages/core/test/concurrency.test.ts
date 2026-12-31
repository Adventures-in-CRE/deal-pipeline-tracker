import { afterAll, describe, expect, test } from "vitest";
import { PipelineError } from "../src/index.ts";
import { AGENT, connect, goodDeal, sam, alex } from "./helpers.ts";

const db = connect(2);
afterAll(() => db.close());
const add = async () => {
  const r = await db.agent.proposeDeal(AGENT, goodDeal());
  if (r.outcome !== "created") throw new Error("setup");
  return r.dealId;
};
const codes = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === "rejected").map((r) => (r.reason as PipelineError).code);
const won = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === "fulfilled").length;
const ROUNDS = 10;

describe("two things at once", () => {
  test("two people approving the same request: one succeeds, one stage change", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const dealId = await add();
      const r = await db.agent.requestMove(AGENT, { dealId, target: "LOI", reason: "x" });
      const rs = await Promise.allSettled([alex, sam, alex, sam].map((p) => db.human.decideRequest(p, { requestId: r.id, decision: "approved", seenKeyVersion: r.keyVersion })));
      expect(won(rs)).toBe(1);
      expect(codes(rs)).toEqual(["CONFLICT", "CONFLICT", "CONFLICT"]);
      const history = await db.human.getHistory(alex, { dealId });
      expect(history.filter((h) => h.action === "stage_changed")).toHaveLength(1);
      expect(history.filter((h) => h.action === "request_approved")).toHaveLength(1);
    }
  });
  test("one approves while the other declines: exactly one decision stands", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const dealId = await add();
      const r = await db.agent.requestMove(AGENT, { dealId, target: "LOI", reason: "x" });
      const rs = await Promise.allSettled([
        db.human.decideRequest(alex, { requestId: r.id, decision: "approved", seenKeyVersion: r.keyVersion }),
        db.human.decideRequest(sam, { requestId: r.id, decision: "declined", seenKeyVersion: r.keyVersion }),
      ]);
      expect(won(rs)).toBe(1);
      expect((await db.human.getDeal(alex, dealId)).stage).toBe(rs[0]!.status === "fulfilled" ? "LOI" : "New");
    }
  });
  test("the same property added at once, spelled differently: one deal, the rest held", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const n = 9000 + i;
      const rs = await Promise.all([["Oak Drive", "Fort Worth", "TX"], ["Oak Dr.", "Ft. Worth", "Texas"], ["OAK DR", "fort worth", "tx"], ["Oak Dr", "Ft Worth", "TX"]].map(([s, city, state], j) =>
        (j % 2 ? db.agent.proposeDeal(AGENT, goodDeal({ name: `N${j}`, address: { street: `${n} ${s}`, city: city!, state: state! } }))
          : db.human.proposeDeal(alex, goodDeal({ name: `N${j}`, address: { street: `${n} ${s}`, city: city!, state: state! } })))));
      expect(rs.filter((r) => r.outcome === "created")).toHaveLength(1);
      expect(rs.filter((r) => r.outcome === "held")).toHaveLength(3);
    }
  });
  test("a price change racing an approval: never an approval of a price nobody saw", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < ROUNDS * 2; i++) {
      const dealId = await add();
      const r = await db.agent.requestMove(AGENT, { dealId, target: "LOI", reason: "x" });
      const change = () => db.agent.updateFacts(AGENT, { dealId, source: "Broker call", sourceDate: "2026-12-02", facts: [{ field: "price", value: 9000000 }] });
      const approve = () => db.human.decideRequest(alex, { requestId: r.id, decision: "approved", seenKeyVersion: r.keyVersion });
      const [approval, changed] = i % 2 ? await Promise.allSettled([approve(), change()]) : (await Promise.allSettled([change(), approve()])).reverse();
      expect(changed!.status).toBe("fulfilled");
      const history = (await db.human.getHistory(alex, { dealId })).reverse().map((h) => h.action + (h.field === "price" ? ":price" : ""));
      const approvedAt = history.indexOf("request_approved"), changedAt = history.lastIndexOf("fact_changed:price");
      if (approval!.status === "fulfilled") { expect(approvedAt).toBeLessThan(changedAt); seen.add("approved first"); }
      else { expect((approval as PromiseRejectedResult).reason).toMatchObject({ code: "STALE" }); expect(approvedAt).toBe(-1); seen.add("changed first"); }
    }
    expect(seen.size).toBeGreaterThan(0);
  });
  test("two people changing the same fact: the second is told, not silently overwritten", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const dealId = await add();
      const save = (who: typeof alex, value: number) => db.human.updateFacts(who, { dealId, source: "Broker", sourceDate: "2026-12-02", seenValues: { price: "$8,000,000" }, facts: [{ field: "price", value }] });
      const rs = await Promise.allSettled([save(alex, 7000000), save(sam, 9000000)]);
      expect(won(rs)).toBe(1);
      expect(codes(rs)).toEqual(["STALE"]);
      expect((await db.human.getDeal(alex, dealId)).facts.price).toBe(rs[0]!.status === "fulfilled" ? "$7,000,000" : "$9,000,000");
    }
  });
  test("changing different facts at once: both are kept", async () => {
    const dealId = await add();
    await Promise.all([
      db.human.updateFacts(alex, { dealId, source: "x", sourceDate: "2026-12-02", seenValues: { price: "$8,000,000" }, facts: [{ field: "price", value: 7000000 }] }),
      db.human.updateFacts(sam, { dealId, source: "x", sourceDate: "2026-12-02", seenValues: { leased: "90%" }, facts: [{ field: "leased", value: 0.95 }] }),
    ]);
    expect((await db.human.getDeal(alex, dealId)).facts).toMatchObject({ price: "$7,000,000", leased: "95%" });
  });
  test("the same move requested several times at once: one is new, the rest were already waiting", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const dealId = await add();
      const rs = await Promise.all([1, 2, 3, 4].map(() => db.agent.requestMove(AGENT, { dealId, target: "LOI", reason: "x" })));
      expect(rs.filter((r) => !r.alreadyWaiting)).toHaveLength(1);
      expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    }
  });
  test("two people settling the same duplicate: one succeeds", async () => {
    const first = goodDeal({ address: { street: "7000 Elm St" } });
    await db.agent.proposeDeal(AGENT, first);
    const held = await db.agent.proposeDeal(AGENT, { ...goodDeal({ price: 7000000, address: { street: "7000 Elm Street" } }) });
    if (held.outcome !== "held") throw new Error("setup");
    const rs = await Promise.allSettled([
      db.human.settleDuplicate(alex, { holdId: held.holdId, outcome: "separate" }),
      db.human.settleDuplicate(sam, { holdId: held.holdId, outcome: "merged", acceptFields: ["price"] }),
    ]);
    expect(won(rs)).toBe(1);
    expect(codes(rs)).toEqual(["CONFLICT"]);
  });
});
