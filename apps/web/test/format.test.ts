import { expect, test } from "vitest";
import type { HistoryEntry } from "../src/api.ts";
import { daysAway, daysUntil, describe as sentence, isWords, shortDate, sourceText } from "../src/format.ts";

const entry = (h: Partial<HistoryEntry>) => ({ id: "1", at: "", changeId: "1", dealId: null, actorType: "agent", actor: "AI analyst", action: "", field: null, oldValue: null, newValue: null, source: null, note: null, ...h }) as HistoryEntry;

test("calendar dates never shift by time zone, and another year is named", () => {
  expect(shortDate("2027-01-29", "2027-03-01")).toBe("Jan 29");
  expect(shortDate("2026-12-31", "2027-01-04")).toBe("Dec 31, 2026");
  expect(sourceText("Rent roll, 2026-12-01")).toBe("Rent roll, Dec 1, 2026");
  expect(sourceText("Listing site")).toBe("Listing site");
});
test("deadlines count days across a year end", () => {
  expect(daysUntil("2027-01-29", "2026-12-31")).toBe(29);
  expect([-2, -1, 0, 1, 29].map(daysAway)).toEqual(["2 days overdue", "1 day overdue", "Today", "1 day", "29 days"]);
});
test("typed words are recognized before saving, and figures are not", () => {
  expect(isWords("price", "Make an offer")).toBe(true);
  expect(isWords("price", "$8,700,000")).toBe(false);
  expect(isWords("leased", "92")).toBe(false); // Refused by the server with its own message, not kept as words.
  expect(isWords("price", " ")).toBe(false);
});
test("every history action reads as plain words, not a code", () => {
  const actions = ["deal_created", "fact_changed", "conflicting_value_added", "buy_box_result", "stage_changed", "move_requested", "request_approved", "request_declined", "request_stale", "request_superseded", "duplicate_held", "duplicate_settled", "confirmed_separate", "note_added", "question_asked", "question_answered", "deadline_added", "deadline_changed", "renamed"];
  for (const action of actions) {
    const text = sentence(entry({ action, field: "price", oldValue: "a", newValue: "b" }));
    expect(text).not.toContain("_");
    expect(text).not.toBe(action.replaceAll("_", " "));
  }
});
test("history keeps the old and the new value", () => {
  expect(sentence(entry({ action: "fact_changed", field: "price", oldValue: "$12,900,000", newValue: "$13,400,000" }))).toBe("Price: $12,900,000 to $13,400,000");
  expect(sentence(entry({ action: "deadline_changed", oldValue: "Offers due, 2027-01-29: open", newValue: "done" }))).toBe("Deadline completed: Offers due, Jan 29, 2027");
});
