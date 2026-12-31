import { z } from "zod";
import { line, lines, needed } from "./text.ts";
import { FACT_FIELDS, GATED_STAGES, NUMERIC_FIELDS, OPEN_STAGES, STAGES } from "./values.ts";

const date = z.iso.date().describe("Calendar date, YYYY-MM-DD");
const source = needed(line("Source", 300), "Source");
const dealName = needed(line("Deal name", 200), "Deal name");
const optionalNote = lines("Note", 4000).nullish();
const label = needed(line("Deadline name", 200), "Deadline name");
const id = z.uuid();

export const addressInput = z.strictObject({
  field: z.literal("address"),
  street: line("Street", 200).nullish(),
  city: line("City", 100).nullish(),
  state: line("State", 50).nullish(),
  text: line("Address text", 500).nullish().describe("The source's words when it gave no usable address"),
  source: source.optional(),
  sourceDate: date.optional(),
}).refine((a) => a.street || a.city || a.state || a.text, "Give at least part of an address.");

export const figureInput = z.strictObject({
  field: z.enum(NUMERIC_FIELDS),
  value: z.union([z.number(), needed(line("Value", 500), "Value")])
    .describe('A figure (8450000, "8,450,000", 0.066 or "6.6%"), or the source\'s own words when it gave none, such as "Make an offer"'),
  basis: z.enum(["in_place", "pro_forma", "unstated"]).optional().describe("Cap rate only. Leave out unless the source states it."),
  relation: z.enum(["replaces", "conflicts"]).default("replaces")
    .describe("'conflicts' keeps this value beside the current one because two sources disagree"),
  source: source.optional(),
  sourceDate: date.optional(),
}).refine((f) => !f.basis || f.field === "cap_rate", "Only a cap rate has a basis.");

export const factInput = z.union([addressInput, figureInput]);

export const proposeDealInput = z.strictObject({
  name: dealName,
  receivedOn: date,
  source,
  facts: z.array(factInput).max(30),
  notes: needed(lines("Notes", 10000), "Notes").nullish(),
  deadlines: z.array(z.strictObject({ label, dueOn: date })).max(20).default([]),
});

export const updateFactsInput = z.strictObject({
  dealId: id,
  source,
  sourceDate: date,
  facts: z.array(factInput).min(1).max(30),
});
/** The current values the caller was looking at (null for unknown), exactly as `facts` shows them. */
const seenValues = z.partialRecord(z.enum(FACT_FIELDS), z.string().max(1000).nullable());
/** The web app may also let a person confirm that a matching address is a separate deal, and guard against overwriting. */
export const updateFactsPersonInput = updateFactsInput.extend({
  confirmSeparate: z.boolean().default(false),
  /** The current values the person had on screen (null for unknown). The save is refused if one has since changed. */
  seenValues: seenValues.optional(),
});

/**
 * `factId` is the id of one of the active, disagreeing values in a deal's `factValues`.
 * `seenValues` must include that fact, so nobody retires a figure they never saw.
 */
export const keepFactInput = z.strictObject({ dealId: id, factId: z.string().regex(/^\d{1,18}$/), seenValues });

export const searchInput = z.strictObject({
  text: line("Search text", 200).optional(),
  stage: z.enum(STAGES).optional(),
  buyBox: z.enum(["pass", "fail", "needs_info"]).optional(),
  limit: z.number().int().min(1).max(500).default(200),
});

export const moveInput = z.strictObject({
  dealId: id,
  to: z.enum(STAGES),
  expectedStage: z.enum(STAGES).optional().describe("Refuses the move if the deal has left this stage since you read it"),
  expectedKeyVersion: z.number().int().optional(),
  note: optionalNote,
});
export const agentMoveInput = z.strictObject({ dealId: id, to: z.enum(OPEN_STAGES), expectedStage: z.enum(STAGES).optional() });

export const requestMoveInput = z.strictObject({
  dealId: id,
  target: z.enum(GATED_STAGES),
  reason: needed(lines("Reason", 4000), "Reason"),
});
export const decideInput = z.strictObject({
  requestId: id,
  decision: z.enum(["approved", "declined"]),
  note: optionalNote,
  seenKeyVersion: z.number().int(),
});
export const settleHoldInput = z.strictObject({
  holdId: id,
  outcome: z.enum(["merged", "kept_existing", "separate"]),
  acceptFields: z.array(z.enum(FACT_FIELDS)).default([]),
  seenKeyVersion: z.number().int().optional(),
  note: optionalNote,
}).refine((h) => h.outcome !== "merged" || h.acceptFields.length > 0, "Choose at least one value to accept.");

export const idInput = z.strictObject({ id });
export const renameInput = z.strictObject({ dealId: id, name: dealName });
export const noteInput = z.strictObject({ dealId: id, body: needed(lines("Notes", 10000), "Notes"), source: source.optional() });
export const questionInput = z.strictObject({ dealId: id, question: needed(lines("Question", 1000), "Question") });
export const answerInput = z.strictObject({ questionId: id, answer: needed(lines("Answer", 4000), "Answer") });
export const deadlineInput = z.strictObject({ dealId: id, label, dueOn: date, source });
export const historyInput = z.strictObject({
  dealId: id.optional(),
  before: z.string().regex(/^\d+$/).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export type FactInput = z.input<typeof factInput>;
export type ProposeDealInput = z.input<typeof proposeDealInput>;
export type UpdateFactsInput = z.input<typeof updateFactsPersonInput>;
export type KeepFactInput = z.input<typeof keepFactInput>;
export type SearchInput = z.input<typeof searchInput>;
export type MoveInput = z.input<typeof moveInput>;
export type RequestMoveInput = z.input<typeof requestMoveInput>;
export type DecideInput = z.input<typeof decideInput>;
export type SettleHoldInput = z.input<typeof settleHoldInput>;
export type RenameInput = z.input<typeof renameInput>;
export type NoteInput = z.input<typeof noteInput>;
export type QuestionInput = z.input<typeof questionInput>;
export type AnswerInput = z.input<typeof answerInput>;
export type DeadlineInput = z.input<typeof deadlineInput>;
export type HistoryInput = z.input<typeof historyInput>;
