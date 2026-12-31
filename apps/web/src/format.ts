import { FIELD_LABELS, parseFigure, type FactField, type NumericField } from "@deal-pipeline/core/values";
import type { BuyBoxResult, Check, HistoryEntry } from "./api.ts";

const ZONE = "America/New_York";
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const long = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const moment = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: ZONE });
const momentYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: ZONE });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: ZONE });

export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(Date.now());
/** Calendar dates (YYYY-MM-DD) are shown as written, whatever the reader's time zone. The year appears when it is not this one. */
export const shortDate = (d: string, now = today()) => (d.slice(0, 4) === now.slice(0, 4) ? day : dayYear).format(new Date(`${d}T00:00:00Z`));
export const fullDate = (d: string) => dayYear.format(new Date(`${d}T00:00:00Z`));
export const longDate = (d: string) => long.format(new Date(`${d}T00:00:00Z`));
export const when = (iso: string, now = today()) => {
  const at = new Date(iso);
  return (new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(at).slice(0, 4) === now.slice(0, 4) ? moment : momentYear).format(at);
};
export const time = (ms: number) => clock.format(ms);
/** History stores a source as "Broker email, 2026-12-01". */
export const sourceText = (s: string) => s.replace(/\d{4}-\d{2}-\d{2}$/, fullDate);
const deadline = (s: string | null) => (s ?? "").replace(/: (open|done)$/, "").replace(/\d{4}-\d{2}-\d{2}/, fullDate);
export const daysUntil = (d: string, now = today()) => Math.round((Date.parse(d) - Date.parse(now)) / 86_400_000);

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const daysAway = (n: number) => (n === 0 ? "Today" : n > 0 ? count(n, "day") : `${count(-n, "day")} overdue`);
export const RESULT: Record<BuyBoxResult, string> = { pass: "Meets criteria", fail: "Outside criteria", needs_info: "Needs information" };
export const label = (field: string) => FIELD_LABELS[field as FactField] ?? field;
export const lower = (s: string) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
/** "Type" is the core's name for the check on the number of suites. */
export const checkName = (c: Pick<Check, "label">) => (c.label === "Type" ? "Suites" : c.label);

/** True when a typed value would be kept as the source's words instead of a figure. */
export function isWords(field: NumericField, typed: string): boolean {
  if (!typed.trim()) return false;
  try { return parseFigure(field, typed) === null; } catch { return false; }
}

export function describe(h: HistoryEntry): string {
  const field = h.field ? label(h.field) : "";
  const result = (v: string | null) => RESULT[v as BuyBoxResult] ?? v;
  switch (h.action) {
    case "deal_created": return `Deal added: ${h.newValue}`;
    case "fact_changed": return h.oldValue === null ? `${field}: ${h.newValue}` : h.oldValue === h.newValue ? `${field} confirmed: ${h.newValue}` : `${field}: ${h.oldValue} to ${h.newValue}`;
    case "conflicting_value_added": return `${field} conflict: ${h.newValue} and ${h.oldValue}`;
    case "buy_box_result": return h.oldValue && h.oldValue !== h.newValue ? `Buy box: ${result(h.oldValue)} to ${result(h.newValue)}` : `Buy box: ${result(h.newValue)}`;
    case "stage_changed": return `Stage: ${h.oldValue} to ${h.newValue}`;
    case "move_requested": return `${h.newValue} approval requested`;
    case "request_approved": return `${h.newValue} approved`;
    case "request_declined": return `${h.newValue} declined`;
    case "request_stale": return `${h.newValue} request expired`;
    case "request_superseded": return `${h.newValue} request cancelled`;
    case "duplicate_held": return `Possible duplicate held: ${h.newValue}`;
    case "duplicate_settled": return ({ merged: "Duplicate settled: same property, values updated", kept_existing: "Duplicate settled: same property, no changes", separate: "Duplicate settled: different property" } as Record<string, string>)[h.newValue ?? ""] ?? "Duplicate settled";
    case "confirmed_separate": return "Separate deal confirmed at this address";
    case "note_added": return `Note: ${h.newValue}`;
    case "question_asked": return `Question: ${h.newValue}`;
    case "question_answered": return `Answer: ${h.newValue} (${h.oldValue})`;
    case "deadline_added": return `Deadline: ${deadline(h.newValue)}`;
    case "deadline_changed": return h.newValue === "done" ? `Deadline completed: ${deadline(h.oldValue)}` : `Deadline reopened: ${deadline(h.oldValue)}`;
    case "renamed": return `Name: ${h.oldValue} to ${h.newValue}`;
    default: return h.action.replaceAll("_", " ");
  }
}
