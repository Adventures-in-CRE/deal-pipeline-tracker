import { z } from "zod";

/**
 * Characters that change how text looks without being seen: direction overrides, zero-width and other invisible
 * characters, and control codes. An approver must see exactly what is stored, and a hidden character inside a street
 * name must not get past the duplicate check. Postgres removes the same set (migration 007); a test compares the two.
 */
const HIDDEN = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\xAD\u034F\u061C\u070F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

/**
 * Zero-width joiners shape words in scripts such as Persian and Hindi, so they stay between those letters.
 * Anywhere else, such as inside a Latin street name, they only hide something.
 */
const STRAY_JOINER = /(?<![\u0600-\u109F\u1780-\u18AF])[\u200C\u200D]|[\u200C\u200D](?![\u0600-\u109F\u1780-\u18AF])/g;

const withoutHidden = (text: string) => text.replace(HIDDEN, "").replace(STRAY_JOINER, "");
export const cleanLines = (text: string) => withoutHidden(text.replace(/\r\n|[\r\x85\u2028\u2029]/g, "\n"));
export const cleanLine = (text: string) => cleanLines(text).replace(/[\t\n]+/g, " ");

const said = (n: number) => n.toLocaleString("en-US");
/** One line of free text. Hidden characters are removed and line breaks become spaces. */
export const line = (label: string, max: number) =>
  z.string({ error: `${label} must be given as text.` }).overwrite(cleanLine).trim().max(max, `${label} can be up to ${said(max)} characters.`);
/** Free text that may run over several lines. */
export const lines = (label: string, max: number) =>
  z.string({ error: `${label} must be given as text.` }).overwrite(cleanLines).trim().max(max, `${label} can be up to ${said(max)} characters.`);
export const needed = (schema: z.ZodString, label: string) => schema.min(1, `${label} cannot be blank.`);

const NAMES: Record<string, string> = {
  dealId: "The deal", requestId: "The request", questionId: "The question", holdId: "The possible duplicate", factId: "The figure", id: "The id",
  receivedOn: "Date received", sourceDate: "Source date", dueOn: "The due date", seenKeyVersion: "The deal version", seenValues: "The figures seen",
  buyBox: "Buy box result", acceptFields: "The values to accept", to: "The new stage", target: "The requested stage", expectedStage: "The stage you saw",
};
type Issue = z.core.$ZodIssue;

const TEXT_NAMES: Record<string, string> = { name: "the deal name", source: "the source", body: "the note", notes: "the notes", note: "the note", reason: "the reason",
  question: "the question", answer: "the answer", label: "the deadline name", street: "the address", city: "the address", state: "the address", text: "the source's words", value: "a value" };

/** Names the fields in an input that carried hidden characters. Line endings do not count. */
export function hiddenTextWarnings(input: unknown): string[] {
  const found = new Set<string>();
  const look = (value: unknown, key: string) => {
    if (typeof value === "string") { if (withoutHidden(value) !== value) found.add(TEXT_NAMES[key] ?? "the text"); }
    else if (Array.isArray(value)) for (const v of value) look(v, key);
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (k !== "seenValues") look(v, k);
  };
  look(input, "");
  return found.size ? [`Hidden characters were removed from ${new Intl.ListFormat("en-US").format(found)}. Check that it still reads as intended.`] : [];
}

/** Says what is wrong in plain English. Messages written in the schemas pass through unchanged. */
export function plainMessage(issue: Issue, path: PropertyKey[] = issue.path): string {
  const key = path.findLast((p) => typeof p === "string") as string | undefined;
  const position = path[0] === "facts" && typeof path[1] === "number" ? `Fact ${path[1] + 1}: ` : path[0] === "deadlines" && typeof path[1] === "number" ? `Deadline ${path[1] + 1}: ` : "";
  const label = key ? (NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)) : "The request";
  switch (issue.code) {
    case "invalid_union": {
      // Report the variant the caller was aiming for: the one whose "field" was accepted.
      const aimed = issue.errors.find((e) => e.length > 0 && !e.some((i) => i.path[0] === "field"));
      return aimed ? plainMessage(aimed[0]!, [...path, ...aimed[0]!.path]) : `${position}${position ? "this is not a fact the pipeline records." : `${label} is not valid.`}`;
    }
    case "unrecognized_keys": return `${position}${issue.keys.map((k) => `"${k}"`).join(", ")} is not a field that can be sent here.`;
    case "invalid_value": return `${position}${label} must be one of: ${issue.values.join(", ")}.`;
    case "invalid_format": return `${position}${issue.format === "date" ? `${label} must be a date written like 2026-12-31.` : `${label} is not a valid reference.`}`;
    case "invalid_type": return `${position}${/^[A-Z].*\.$/.test(issue.message) ? issue.message : `${label} is missing or is not the right kind of value.`}`;
    case "too_big": case "too_small": return `${position}${/^[A-Z][^:]*\.$/.test(issue.message) ? issue.message : `${label} has too ${issue.code === "too_big" ? "many or too large" : "few or too small"} values.`}`;
    default: return `${position}${issue.message}`;
  }
}
