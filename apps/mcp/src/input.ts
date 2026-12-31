import { FACT_FIELDS, GATED_STAGES, NUMERIC_FIELDS, PipelineError, plainMessage } from "@deal-pipeline/core";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import type { z } from "zod";

/**
 * Tells clients what a tool accepts, but leaves the checking to checkInput. The SDK's own check runs before any of our
 * code and can only say "Invalid input". Every handler must call checkInput before using what it was sent.
 */
export function statedOnly(schema: z.ZodObject): StandardSchemaWithJSON<unknown, unknown> {
  return { "~standard": { version: 1, vendor: "deal-pipeline", jsonSchema: schema["~standard"].jsonSchema, validate: (value) => ({ value }) } };
}

const has = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);

/** What the tool wanted, where core's sentence does not already say. */
function expected(schema: z.ZodObject, issue: z.core.$ZodIssue, sentFact: unknown): string {
  const [top, index] = issue.path, last = issue.path.at(-1);
  if (top === "facts" && typeof index === "number") {
    if (issue.code !== "invalid_union" && issue.code !== "custom") return "";
    if (sentFact === "address") return 'An address takes "street", "city" and "state", or the source\'s words as "text".';
    if (has(NUMERIC_FIELDS, sentFact)) return `${sentFact} takes "value": a figure, or the source's own words.`;
    return `"field" must be one of: ${FACT_FIELDS.join(", ")}.`;
  }
  switch (issue.code) {
    case "unrecognized_keys": return issue.path.length ? "" : `This tool takes ${Object.keys(schema.shape).join(", ") || "no arguments"}.`;
    case "invalid_type": return `Expected ${/^[aeiou]/.test(issue.expected) ? "an" : "a"} ${issue.expected}.`;
    case "too_big": return typeof issue.maximum === "number" ? `The most is ${issue.maximum}.` : "";
    case "too_small": return typeof issue.minimum === "number" && issue.origin !== "string" ? `The least is ${issue.minimum}.` : "";
    case "invalid_format": return last === "before" ? "Use the id of the last history entry you read." : issue.format === "date" ? "" : "Use an ID from find_deals or read_deal.";
    default: return "";
  }
}

/** Returns the checked input, or refuses with a sentence for each problem that names the argument and what it takes. */
export function checkInput<S extends z.ZodObject>(schema: S, sent: unknown): z.output<S> {
  const result = schema.safeParse(sent ?? {});
  if (result.success) return result.data;
  const given = (sent ?? {}) as Record<string, unknown>;
  // Asking for a gated stage is a rule to explain, not a typing mistake.
  if (has(GATED_STAGES, given.to) && "to" in schema.shape) throw new PipelineError("APPROVAL_REQUIRED", `Moving to ${given.to} needs an approval.`);
  const problems = result.error.issues.map((issue) => {
    const [top, index] = issue.path;
    const sentFact = top === "facts" && typeof index === "number" && Array.isArray(given.facts) ? (given.facts[index] as { field?: unknown } | null)?.field : undefined;
    const where = issue.path.map((p) => (typeof p === "number" ? `[${p}]` : String(p))).join(".").replaceAll(".[", "[");
    const fact = typeof sentFact === "string" ? ` (${has(FACT_FIELDS, sentFact) ? sentFact : JSON.stringify(sentFact.slice(0, 40))})` : "";
    const said = plainMessage(issue).replace(/^(Fact|Deadline) \d+: /, "");
    return `${where ? `${where}${fact}: ` : ""}${said} ${expected(schema, issue, sentFact)}`.trim();
  });
  const shown = problems.slice(0, 10);
  throw new PipelineError("INVALID", shown.join("\n") + (problems.length > 10 ? `\nAnd ${problems.length - 10} more.` : ""));
}
