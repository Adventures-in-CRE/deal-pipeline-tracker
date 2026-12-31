export type ErrorCode =
  | "APPROVAL_REQUIRED"
  | "NOT_ALLOWED"
  | "STALE"
  | "DUPLICATE_PROPERTY"
  | "INVALID"
  | "NOT_FOUND"
  | "CONFLICT"
  | "NOT_SIGNED_IN";

/** An expected refusal. `message` is plain English and safe to show to a person or an agent. */
export class PipelineError extends Error {
  readonly code: ErrorCode;
  readonly detail?: string;
  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "PipelineError";
    this.code = code;
    if (detail) this.detail = detail;
  }
}

const BY_SQLSTATE: Record<string, ErrorCode> = {
  DP001: "APPROVAL_REQUIRED",
  DP002: "NOT_ALLOWED",
  DP003: "STALE",
  DP004: "DUPLICATE_PROPERTY",
  DP005: "INVALID",
  DP006: "NOT_FOUND",
  DP007: "CONFLICT",
  DP008: "NOT_ALLOWED",
  DP009: "NOT_SIGNED_IN",
  "42501": "NOT_ALLOWED",
};

/** Turns a database refusal into a PipelineError. Anything unexpected is returned unchanged. */
export function fromDatabase(error: unknown): unknown {
  if (error instanceof PipelineError || typeof error !== "object" || error === null) return error;
  const e = error as { code?: string; message?: string; detail?: string; constraint?: string };
  const code = e.code ? BY_SQLSTATE[e.code] : undefined;
  if (code) return new PipelineError(code, e.code === "42501" ? "That is not allowed." : (e.message ?? "Refused."), e.code === "42501" ? undefined : e.detail);
  if (e.code === "23505" && e.constraint === "deals_one_per_property")
    return new PipelineError("DUPLICATE_PROPERTY", "This address is already in the pipeline.");
  if (e.code === "23505") return new PipelineError("CONFLICT", "Someone else already did this.");
  if (e.code === "23514" || e.code === "22P02" || e.code === "22003" || e.code === "23502")
    return new PipelineError("INVALID", e.constraint === "facts_range" ? "That value is outside the possible range for this fact." : "One of the values is not valid.");
  if (e.code === "22021") return new PipelineError("INVALID", "The text contains a character that cannot be stored.");
  if (e.code === "23503") return new PipelineError("NOT_FOUND", "The deal was not found.");
  return error;
}
