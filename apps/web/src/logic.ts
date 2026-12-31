import { FACT_FIELDS, FIELD_LABELS, GATED_STAGES, OPEN_STAGES, STAGES, type FactField, type Stage } from "@deal-pipeline/core/values";
import type { Check, Deal, DealSummary, Fact, HistoryEntry, Hold, Monday, StageRequest } from "./api.ts";
import { checkName, fullDate, lower } from "./format.ts";

/** The fact each buy box check reads. Average suite is worked out from two of them. */
export const FIELD_OF: Record<string, FactField | null> = {
  price: "price", cap_rate: "cap_rate", size: "size_sf", average_suite: null, leased: "leased", type: "suites", year_built: "year_built", clear_height: "clear_height_ft", market: "address",
};
/** The order figures are read in, on every screen. */
export const CHECK_ORDER = Object.keys(FIELD_OF);
export const isGated = (stage: string) => (GATED_STAGES as readonly string[]).includes(stage);

/** The step after this one, and whether a person must approve it. Closed and Passed have none. */
export function nextStep(stage: Stage): string | null {
  const next = stage === "Closed" || stage === "Passed" ? undefined : STAGES[STAGES.indexOf(stage) + 1];
  return next ? `Next: ${next}${isGated(next) ? ", approval required" : ""}` : null;
}

export const activeFacts = (deal: Pick<Deal, "factValues">, field: FactField) => deal.factValues.filter((f) => f.field === field && f.active);

export type OpenItem =
  | { kind: "conflict"; field: FactField; name: string; values: Fact[] }
  | { kind: "words" | "missing" | "pro_forma"; field: FactField; name: string; shown: string | null }
  | { kind: "basis"; field: "cap_rate"; name: string; shown: string }
  | { kind: "raised"; field: "address"; name: string; question: string };

/** Questions the server raises about a check, which the items for that check already ask in fewer words. */
const asksAboutCheck = (deal: Pick<Deal, "checks">, question: string) => question.startsWith("Which is right for ") || question.startsWith("Is the cap rate on in-place NOI?") || deal.checks.some((c) => c.reason === question);

/** What the buy box still needs from a person, read from the checks and the facts behind them. */
export function openItems(deal: Pick<Deal, "checks" | "factValues" | "questions">): OpenItem[] {
  const items: OpenItem[] = [];
  for (const key of CHECK_ORDER) {
    const check = deal.checks.find((c) => c.key === key), field = FIELD_OF[key];
    if (!check || !field) continue;
    const name = checkName(check), values = activeFacts(deal, field);
    if (check.result === "needs_info") {
      if (values.length > 1) items.push({ kind: "conflict", field, name, values });
      else if (field === "address" || values.length === 0) items.push({ kind: "missing", field, name: field === "address" ? "State" : name, shown: null });
      else if (values[0]!.value === null) items.push({ kind: "words", field, name, shown: values[0]!.shown });
      else if (values[0]!.basis === "pro_forma") items.push({ kind: "pro_forma", field, name, shown: values[0]!.shown });
      else items.push({ kind: "missing", field, name, shown: values[0]!.shown });
    }
    if (check.flag) items.push({ kind: "basis", field: "cap_rate", name, shown: check.valueUsed ?? "" });
  }
  // Anything else the server raises is shown in its own words. Today these are all about the address, such as a likely duplicate.
  for (const q of deal.questions) if (q.id === null && !asksAboutCheck(deal, q.question)) items.push({ kind: "raised", field: "address", name: "Address", question: q.question });
  return items;
}
export function itemText(i: OpenItem): string {
  switch (i.kind) {
    case "conflict": return `${i.name} conflict: ${i.values.map((v) => v.shown).toReversed().join(" or ")}`;
    case "words": return `${i.name} not stated: ${i.shown}`;
    case "missing": return `${i.name} missing`;
    case "pro_forma": return `${i.name} is pro forma only: ${i.shown}`;
    case "basis": return "Cap rate basis not confirmed";
    case "raised": return i.question;
  }
}
/** What a held listing says about the deal it matches. A listing with no figures confirms nothing, so it never reads as a match. */
export function listingSummary(hold: Pick<Hold, "facts" | "readable">): { fails: boolean; text: string } {
  if (!hold.readable) return { fails: true, text: "Unreadable listing" };
  const names = (l: typeof hold.facts) => FACT_FIELDS.filter((f) => l.some((x) => x.field === f)).map((f) => lower(FIELD_LABELS[f]));
  const figures = hold.facts.filter((f) => f.field !== "address"), given = names(figures), differs = names(figures.filter((f) => f.differs));
  if (!given.length) return { fails: false, text: "No figures given" };
  if (differs.length) return { fails: false, text: `Different: ${differs.join(", ")}` };
  return { fails: false, text: given.length === FACT_FIELDS.length - 1 ? "All figures match" : `Matches only: ${given.join(", ")}` };
}
/** A held listing's price, cap rate and anything else that differs, each saying what it is. */
export function listingFigures(hold: Pick<Hold, "facts">): string[] {
  const named = ({ field, shown }: Hold["facts"][number]) => field === "cap_rate" ? `${shown} cap rate` : field === "leased" ? `${shown} leased` : field === "price" || field === "size_sf" ? shown : `${lower(FIELD_LABELS[field])} ${shown}`;
  const first: FactField[] = ["price", "cap_rate"];
  return [...first, ...FACT_FIELDS.filter((f) => f !== "address" && !first.includes(f))]
    .flatMap((field) => hold.facts.filter((f) => f.field === field && (f.differs || first.includes(field)))).map(named);
}
/** Everything a person should see before a gated move. */
export function openFlags(deal: Deal): { fails: boolean; text: string }[] {
  return [
    ...deal.checks.filter((c) => c.result === "fail").map((c) => ({ fails: true, text: `${checkName(c)} outside buy box: ${c.valueUsed ?? "unknown"}` })),
    ...openItems(deal).map((i) => ({ fails: false, text: itemText(i) })),
    ...deal.questions.filter((q) => q.id !== null && q.status === "open").map((q) => ({ fails: false, text: q.question })),
    ...deal.duplicates.filter((d) => d.status === "pending").map((d) => ({ fails: false, text: `Possible duplicate: ${d.name}` })),
    ...deal.deadlines.filter((d) => d.status === "open").map((d) => ({ fails: false, text: `${d.label} ${fullDate(d.dueOn)}` })),
  ];
}

/** A deal's problems in as few words as the list allows. */
export function issueLines(deal: Pick<DealSummary, "issues">): { fails: boolean; text: string }[] {
  const names = (l: typeof deal.issues) => l.map((i) => lower(checkName(i))).join(", ");
  const fails = deal.issues.filter((i) => i.result === "fail");
  const open = deal.issues.filter((i) => i.result === "needs_info");
  // Average suite only repeats a gap or conflict in size or suites.
  const conflicts = open.filter((i) => i.reason?.startsWith("Sources disagree") && i.label !== "Average suite");
  const proForma = open.filter((i) => i.reason?.startsWith("Only a pro forma"));
  const missing = open.filter((i) => !conflicts.includes(i) && !proForma.includes(i) && i.label !== "Average suite");
  return [
    ...(fails.length ? [{ fails: true, text: `Outside: ${names(fails)}` }] : []),
    ...(missing.length ? [{ fails: false, text: `Missing: ${names(missing)}` }] : []),
    ...conflicts.map((i) => ({ fails: false, text: `${checkName(i)} conflict` })),
    ...proForma.map((i) => ({ fails: false, text: `${checkName(i)} is pro forma` })),
  ];
}

export interface Sections {
  approval: { deal: DealSummary; request: StageRequest }[];
  duplicates: { deal: DealSummary; holds: Hold[] }[];
  information: DealSummary[];
  advance: DealSummary[];
  outside: DealSummary[];
  /** Stuck at LOI or Under Contract, where nothing above lists them. */
  past: DealSummary[];
  expired: { deal: DealSummary; request: StageRequest }[];
}
/** Places each open deal in the one section that says what it needs next. Held listings go under the deal they may repeat. */
export function sections(m: Monday, deals: DealSummary[]): Sections {
  const find = (id: string) => deals.find((d) => d.id === id);
  const withDeal = <T,>(items: T[], id: (t: T) => string) => items.flatMap((t) => { const deal = find(id(t)); return deal ? [{ deal, item: t }] : []; });
  const approval = withDeal(m.decisions.requests, (r) => r.dealId).map(({ deal, item }) => ({ deal, request: item }));
  const duplicates = deals.flatMap((deal) => { const holds = m.decisions.duplicates.filter((h) => h.matchedDealId === deal.id); return holds.length ? [{ deal, holds }] : []; });
  const expired = withDeal(m.staleRequests, (r) => r.dealId).map(({ deal, item }) => ({ deal, request: item }));
  const placed = new Set([...approval, ...duplicates, ...expired].map((x) => x.deal.id));
  const rest = deals.filter((d) => !placed.has(d.id)).toSorted((a, b) => b.daysInStage - a.daysInStage || a.name.localeCompare(b.name));
  const open = rest.filter((d) => (OPEN_STAGES as readonly string[]).includes(d.stage));
  return {
    approval, duplicates, expired,
    information: open.filter((d) => d.buyBox === "needs_info"),
    advance: open.filter((d) => d.buyBox === "pass"),
    outside: open.filter((d) => d.buyBox === "fail"),
    past: rest.filter((d) => d.stuck && !open.includes(d)),
  };
}

/** Groups history so one action, or one data load, is one row. Order is kept. */
export function historyRows(entries: HistoryEntry[]): HistoryEntry[][] {
  const rows: HistoryEntry[][] = [];
  for (const h of entries) {
    const last = rows.at(-1)?.[0];
    if (last && (last.changeId === h.changeId || (last.actorType === "system" && h.actorType === "system" && last.actor === h.actor))) rows.at(-1)!.push(h);
    else rows.push([h]);
  }
  return rows;
}
/** The fact a request's figure came from: the newest match recorded before it was asked. */
export const sourceAtRequest = (facts: Fact[], field: FactField, shown: string, requestedAt: string) =>
  facts.filter((f) => f.field === field && f.shown === shown && Date.parse(f.recordedAt) <= Date.parse(requestedAt)).toSorted((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))[0];
/** Notes added while a request waits. Whoever asked could not mention them, so the person deciding must see them. Newest first. */
export const notesSince = (r: Pick<StageRequest, "requestedAt">, deal: Pick<Deal, "notes">) => deal.notes.filter((n) => Date.parse(n.at) > Date.parse(r.requestedAt));
/** What the stage bar shows for a request: where the deal is now, and the stage asked for only while that is undecided. */
export const requestTrack = (r: Pick<StageRequest, "status" | "target">, deal: Pick<Deal, "stage">): { stage: Stage; target?: Stage } => ({ stage: deal.stage, ...(r.status === "pending" ? { target: r.target } : {}) });
/** A decline leaves the deal where it was, so until it moves a person can still make the move themselves. */
export const canReverse = (r: Pick<StageRequest, "status" | "fromStage">, deal: Pick<Deal, "stage">) => r.status === "declined" && deal.stage === r.fromStage;
export const checkOf = (checks: Check[], key: string) => checks.find((c) => c.key === key);
