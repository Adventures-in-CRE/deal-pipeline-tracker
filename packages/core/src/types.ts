import type { FactField, GatedStage, Stage } from "./values.ts";

/** The verified caller. An MCP server must always use AGENT, whoever authorized the connection. */
export type Actor = { readonly type: "person"; readonly email: string } | { readonly type: "agent" } | { readonly type: "system"; readonly task: string };
export const AGENT: Actor = Object.freeze({ type: "agent" });
/** For data loads run on the server with the owner login. It can never decide, settle or make a gated move. */
export const system = (task: string): Actor => Object.freeze({ type: "system", task });
export const person = (email: string): Actor => Object.freeze({ type: "person", email: email.trim().toLowerCase() });

export type BuyBoxResult = "pass" | "fail" | "needs_info";
export interface Person { email: string; name: string; role: "admin" | "member" }

export interface BuyBoxCheck {
  key: string;
  label: string;
  rule: string;
  result: BuyBoxResult;
  valueUsed: string | null;
  reason: string | null;
  flag: string | null;
}
export interface Fact {
  id: string;
  field: FactField;
  /** Exact decimal as text, or null when the source gave no figure. */
  value: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  text: string | null;
  basis: "in_place" | "pro_forma" | "unstated" | null;
  shown: string;
  source: string;
  sourceDate: string;
  active: boolean;
  recordedBy: string;
  recordedAt: Date;
}
export interface DealSummary {
  id: string;
  name: string;
  stage: Stage;
  daysInStage: number;
  stuck: boolean;
  receivedOn: string;
  source: string;
  keyVersion: number;
  buyBox: BuyBoxResult;
  /** Labels of checks that did not pass, e.g. "Price: is missing." */
  issues: { label: string; result: BuyBoxResult; valueUsed: string | null; reason: string | null }[];
  flags: string[];
  /** Current value of each fact as text. Absent means unknown; two sources that disagree read "A or B". */
  facts: Partial<Record<FactField, string>>;
  nextDeadline: { label: string; dueOn: string } | null;
  pendingRequests: number;
  pendingDuplicates: number;
}
export interface StageRequest {
  id: string;
  dealId: string;
  dealName: string;
  dealStage: Stage;
  target: GatedStage;
  reason: string;
  status: "pending" | "stale" | "approved" | "declined" | "superseded";
  statusReason: string | null;
  statusAt: Date | null;
  fromStage: Stage;
  keyVersion: number;
  snapshot: {
    name: string;
    stage: Stage;
    buyBoxResult: BuyBoxResult;
    keyFacts: Partial<Record<FactField, { shown: string; value?: string; basis?: string }[]>>;
    checks: BuyBoxCheck[];
  };
  requestedBy: string;
  requestedByType: "person" | "agent";
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
}
export interface HeldFact {
  field: FactField;
  shown: string;
  /** Cap rate only, as on Fact. Null for other facts and when the listing gave no figure. */
  basis: Fact["basis"];
  current: string | null;
  differs: boolean;
  source: string;
  sourceDate: string;
}
export interface DuplicateHold {
  id: string;
  matchedDealId: string;
  matchedDealName: string;
  matchedDealStage: Stage;
  matchedKeyVersion: number;
  status: "pending" | "merged" | "kept_existing" | "separate";
  name: string;
  source: string;
  receivedOn: string | null;
  notes: string | null;
  facts: HeldFact[];
  deadlines: { label: string; dueOn: string }[];
  /** False when the stored proposal could not be read; it can only be dismissed. */
  readable: boolean;
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
}
export interface OpenQuestion {
  /** Null for questions the system raises itself; those close when the fact arrives. */
  id: string | null;
  question: string;
  status: "open" | "answered";
  answer: string | null;
  askedBy: string;
  askedAt: Date | null;
  answeredBy: string | null;
}
export interface Deadline { id: string; dealId: string; label: string; dueOn: string; source: string; status: "open" | "done" }
export interface Note { id: string; body: string; source: string | null; by: string; byType: "person" | "agent" | "system"; at: Date }
export interface HistoryEntry {
  id: string;
  at: Date;
  changeId: string;
  dealId: string | null;
  actorType: "person" | "agent" | "system";
  actor: string;
  action: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  source: string | null;
  note: string | null;
}
export interface DealDetail extends DealSummary {
  createdBy: string;
  factValues: Fact[];
  checks: BuyBoxCheck[];
  questions: OpenQuestion[];
  deadlines: Deadline[];
  notes: Note[];
  requests: StageRequest[];
  duplicates: DuplicateHold[];
  /** Similar name or a nearby number on the same street. Not duplicates. */
  related: { id: string; name: string; stage: Stage; address: string | null; why: string }[];
}
/** Things the caller should be told, such as hidden characters that were removed. Pass them on. */
export interface Warned { warnings: string[] }
export interface MondaySummary {
  asOf: string;
  decisions: { requests: StageRequest[]; duplicates: DuplicateHold[] };
  /** Requests that went out of date and were not resubmitted. */
  staleRequests: StageRequest[];
  stuck: DealSummary[];
  newDeals: DealSummary[];
  latestArrival: { id: string; name: string; receivedOn: string } | null;
  deadlines: (Deadline & { dealName: string; daysAway: number })[];
  counts: { stage: Stage; deals: number }[];
}
export type ProposeResult =
  | { outcome: "created"; dealId: string; buyBox: BuyBoxResult; warnings: string[] }
  | { outcome: "held"; holdId: string; matchedDealId: string; matchedDealName: string; warnings: string[] };
