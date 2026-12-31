import { expect, test } from "vitest";
import type { Check, Deal, DealSummary, Fact, HistoryEntry, Hold, Monday, StageRequest } from "../src/api.ts";
import { canReverse, historyRows, issueLines, itemText, listingFigures, listingSummary, nextStep, notesSince, openFlags, openItems, requestTrack, sections, sourceAtRequest } from "../src/logic.ts";

const check = (key: string, label: string, c: Partial<Check> = {}): Check => ({ key, label, rule: "", result: "pass", valueUsed: "x", reason: null, flag: null, ...c });
const fact = (field: Fact["field"], shown: string, f: Partial<Fact> = {}) => ({ id: shown, field, value: "1", shown, basis: null, active: true, source: "Broker email", sourceDate: "2026-12-16", recordedAt: "2026-12-16T12:00:00Z", ...f }) as Fact;
const detail = (d: Partial<Deal>) => ({ checks: [], factValues: [], questions: [], duplicates: [], deadlines: [], ...d }) as unknown as Deal;
const deal = (id: string, d: Partial<DealSummary> = {}) => ({ id, name: id, stage: "New", daysInStage: 1, stuck: false, buyBox: "pass", issues: [], flags: [], facts: {}, ...d }) as DealSummary;
const monday = (m: { requests?: string[]; duplicates?: string[]; stale?: string[] }) => ({
  decisions: { requests: (m.requests ?? []).map((dealId) => ({ id: `r-${dealId}`, dealId }) as StageRequest), duplicates: (m.duplicates ?? []).map((matchedDealId) => ({ id: `h-${matchedDealId}`, matchedDealId }) as Hold) },
  staleRequests: (m.stale ?? []).map((dealId) => ({ id: `s-${dealId}`, dealId }) as StageRequest),
}) as unknown as Monday;

test("a conflict offers every source, and a flagged cap rate stays open though it passes", () => {
  const d = detail({
    checks: [check("size", "Size", { result: "needs_info", reason: "Sources disagree on size." }), check("cap_rate", "Cap rate", { valueUsed: "6.2%", flag: "Basis not confirmed" })],
    factValues: [fact("size_sf", "53,600 SF"), fact("size_sf", "58,000 SF"), fact("size_sf", "60,000 SF", { active: false }), fact("cap_rate", "6.2%")],
  });
  const items = openItems(d);
  expect(items.map((i) => i.kind)).toEqual(["basis", "conflict"]);
  const conflict = items.find((i) => i.kind === "conflict");
  expect(conflict?.values.map((v) => v.shown)).toEqual(["53,600 SF", "58,000 SF"]);
  expect(items.map(itemText)).toEqual(["Cap rate basis not confirmed", "Size conflict: 58,000 SF or 53,600 SF"]);
});
test("a source's own words are shown, and a gap is not called zero", () => {
  const d = detail({
    checks: [check("price", "Price", { result: "needs_info", valueUsed: '"Make an offer"' }), check("leased", "Leased", { result: "needs_info", valueUsed: null }), check("cap_rate", "Cap rate", { result: "needs_info", reason: "Only a pro forma cap rate was given. The rule needs in-place." })],
    factValues: [fact("price", '"Make an offer"', { value: null }), fact("cap_rate", "7.0% (pro forma)", { basis: "pro_forma" })],
  });
  expect(openItems(d).map(itemText)).toEqual(['Price not stated: "Make an offer"', "Cap rate is pro forma only: 7.0% (pro forma)", "Leased missing"]);
});
test("an approval lists everything still open", () => {
  const d = detail({
    checks: [check("market", "Market", { result: "fail", valueUsed: "OH" })],
    questions: [{ id: "q", question: "Taxes?", status: "open" }, { id: "a", question: "Roof?", status: "answered" }, { id: null, question: "The address is incomplete, so duplicates cannot be fully checked.", status: "open" }] as Deal["questions"],
    duplicates: [{ name: "Twin", status: "pending" }, { name: "Old", status: "separate" }] as Deal["duplicates"],
    deadlines: [{ label: "Offers due", dueOn: "2027-01-29", status: "open" }, { label: "Tour", dueOn: "2027-01-02", status: "done" }] as Deal["deadlines"],
  });
  expect(openFlags(d).map((f) => f.text)).toEqual(["Market outside buy box: OH", "The address is incomplete, so duplicates cannot be fully checked.", "Taxes?", "Possible duplicate: Twin", "Offers due Jan 29, 2027"]);
});
test("list issues name each kind of problem once", () => {
  const issue = (label: string, result: "fail" | "needs_info", reason: string | null = null) => ({ label, result, valueUsed: null, reason });
  expect(issueLines({ issues: [issue("Type", "fail"), issue("Size", "needs_info", "Sources disagree on size."), issue("Average suite", "needs_info", "Sources disagree, and not every figure passes."), issue("Price", "needs_info", "Price is missing.")] }).map((l) => l.text))
    .toEqual(["Outside: suites", "Missing: price", "Size conflict"]);
});
test("each open deal appears in one section, and no stuck deal is lost", () => {
  const all = [
    deal("asked"), deal("twin", { daysInStage: 30, stuck: true }), deal("old", { buyBox: "fail" }), deal("gap", { buyBox: "needs_info", daysInStage: 3 }), deal("gap2", { buyBox: "needs_info", daysInStage: 20, stuck: true }),
    deal("ready", { stage: "Screening" }), deal("outside", { buyBox: "fail" }), deal("loi", { stage: "LOI", stuck: true, daysInStage: 40 }), deal("fresh loi", { stage: "LOI" }), deal("gone", { stage: "Passed", buyBox: "fail" }),
  ];
  const s = sections(monday({ requests: ["asked", "not loaded yet"], duplicates: ["twin"], stale: ["old"] }), all);
  const ids = (x: (DealSummary | { deal: DealSummary })[]) => x.map((d) => ("deal" in d ? d.deal.id : d.id));
  expect(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, ids(v)]))).toEqual({ approval: ["asked"], duplicates: ["twin"], expired: ["old"], information: ["gap2", "gap"], advance: ["ready"], outside: ["outside"], past: ["loi"] });
});
test("history groups one action and one import, and never people", () => {
  const h = (id: string, changeId: string, actorType: HistoryEntry["actorType"]) => ({ id, changeId, actorType, actor: actorType }) as HistoryEntry;
  expect(historyRows([h("6", "c", "person"), h("5", "c", "person"), h("4", "b", "person"), h("3", "a2", "system"), h("2", "a1", "system"), h("1", "z", "agent")]).map((r) => r.map((x) => x.id))).toEqual([["6", "5"], ["4"], ["3", "2"], ["1"]]);
});
test("a request's figure is traced to the source it had when it was asked", () => {
  const facts = [
    fact("price", "$13,400,000", { source: "Broker call", recordedAt: "2026-12-31T12:00:00Z" }),
    fact("price", "$12,900,000", { id: "late", source: "Listing site", recordedAt: "2027-01-02T12:00:00Z" }),
    fact("price", "$12,900,000", { id: "early", source: "Broker email", recordedAt: "2026-12-10T12:00:00Z", active: false }),
  ];
  expect(sourceAtRequest(facts, "price", "$12,900,000", "2026-12-30T00:00:00Z")?.id).toBe("early");
});
test("a held listing only confirms the figures it gave", () => {
  const held = (field: string, differs = false) => ({ field, differs, shown: "x", current: "x" }) as Hold["facts"][number];
  const says = (facts: Hold["facts"], readable = true) => listingSummary({ facts, readable }).text;
  const all = ["size_sf", "suites", "leased", "year_built", "clear_height_ft", "price", "cap_rate"];
  expect(says([held("address")])).toBe("No figures given");
  expect(says([])).toBe("No figures given");
  expect(says([held("address"), held("price")])).toBe("Matches only: price");
  expect(says([held("address"), ...all.map((f) => held(f))])).toBe("All figures match");
  expect(says([held("size_sf"), held("price", true), held("cap_rate", true)])).toBe("Different: price, cap rate");
  expect(says([held("address")], false)).toBe("Unreadable listing");
});
test("the next step is named, with who must act", () => {
  expect((["New", "Underwriting", "LOI", "Closed", "Passed"] as const).map(nextStep)).toEqual(["Next: Screening", "Next: LOI, approval required", "Next: Under Contract, approval required", null, null]);
});
test("only a decline on a deal that has not moved since can be reversed", () => {
  const r = (status: StageRequest["status"]) => ({ status, fromStage: "Underwriting" }) as StageRequest;
  expect([canReverse(r("declined"), { stage: "Underwriting" }), canReverse(r("declined"), { stage: "LOI" }), canReverse(r("approved"), { stage: "Underwriting" })]).toEqual([true, false, false]);
});
test("two listings for one deal are kept together under it", () => {
  const s = sections(monday({ duplicates: ["twin", "twin"] }), [deal("twin")]);
  expect(s.duplicates.map((d) => [d.deal.id, d.holds.length])).toEqual([["twin", 2]]);
  expect(s.advance).toEqual([]);
});
test("a listing's figures say what they are, and matching ones beyond price and cap rate are left out", () => {
  const f = (field: string, shown: string, differs: boolean) => ({ field, shown, differs }) as Hold["facts"][number];
  expect(listingFigures({ facts: [f("address", "1 Main", false), f("leased", "90%", true), f("size_sf", "62,400 SF", false), f("year_built", "1999", true), f("cap_rate", "6.8%", true), f("price", "$8,450,000", true)] })).toEqual(["$8,450,000", "6.8% cap rate", "90% leased", "year built 1999"]);
});
test("each thing the server raises about an address is shown in its own words, on the deal and in an approval", () => {
  const raised = ["The address is incomplete, so duplicates cannot be fully checked.", "The address has letters from another alphabet, so duplicates cannot be fully checked.", "The address matches Cedar Bend Business Park. Is this the same property?"];
  const d = detail({
    checks: [check("price", "Price", { result: "needs_info", reason: "Price is missing." }), check("size", "Size", { result: "needs_info", reason: "Sources disagree on size." }), check("cap_rate", "Cap rate", { valueUsed: "6.2%", flag: "Basis not confirmed" })],
    factValues: [fact("size_sf", "53,600 SF"), fact("size_sf", "58,000 SF"), fact("cap_rate", "6.2%")],
    questions: ["Price is missing.", "Which is right for size: 53,600 SF (Rent roll) or 58,000 SF (Flyer)?", "Is the cap rate on in-place NOI? The source does not say.", ...raised].map((question) => ({ id: null, question, status: "open" })) as Deal["questions"],
  });
  // The first three are already asked by the price, size and cap rate items, so only the address ones are added.
  expect(openItems(d).map(itemText).slice(-3)).toEqual(raised);
  expect(openItems(d)).toHaveLength(6);
  expect(openFlags(d).map((f) => f.text)).toEqual(expect.arrayContaining(raised));
});
test("the stage bar shows where the deal is, and the requested stage only while it is undecided", () => {
  const at = (status: StageRequest["status"], stage: "Underwriting" | "LOI") => requestTrack({ status, target: "LOI" }, { stage });
  expect(at("pending", "Underwriting")).toEqual({ stage: "Underwriting", target: "LOI" });
  expect(at("approved", "LOI")).toEqual({ stage: "LOI" });
  for (const status of ["declined", "stale", "superseded"] as const) expect(at(status, "Underwriting")).toEqual({ stage: "Underwriting" });
});
test("only notes added after the request are put in front of the approver", () => {
  const notes = [{ id: "after", at: "2026-12-31T15:00:00.001Z" }, { id: "same", at: "2026-12-31T15:00:00.000Z" }, { id: "before", at: "2026-12-30T15:00:00Z" }] as Deal["notes"];
  expect(notesSince({ requestedAt: "2026-12-31T15:00:00.000Z" }, { notes }).map((n) => n.id)).toEqual(["after"]);
});
