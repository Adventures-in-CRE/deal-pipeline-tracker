import { PipelineError } from "./errors.ts";

export const STAGES = ["New", "Screening", "Underwriting", "LOI", "Under Contract", "Closed", "Passed"] as const;
export const GATED_STAGES = ["LOI", "Under Contract", "Closed", "Passed"] as const;
export const OPEN_STAGES = ["New", "Screening", "Underwriting"] as const;
export type Stage = (typeof STAGES)[number];
export type GatedStage = (typeof GATED_STAGES)[number];

export const NUMERIC_FIELDS = ["size_sf", "suites", "leased", "year_built", "clear_height_ft", "price", "cap_rate"] as const;
export const FACT_FIELDS = ["address", ...NUMERIC_FIELDS] as const;
export type NumericField = (typeof NUMERIC_FIELDS)[number];
export type FactField = (typeof FACT_FIELDS)[number];

export const FIELD_LABELS: Record<FactField, string> = {
  address: "Address",
  size_sf: "Size",
  suites: "Suites",
  leased: "Leased",
  year_built: "Year built",
  clear_height_ft: "Clear height",
  price: "Price",
  cap_rate: "Cap rate",
};

const PERCENT: ReadonlySet<string> = new Set(["leased", "cap_rate"]);

function shiftTwoPlaces(decimal: string): string {
  const [whole = "0", fraction = ""] = decimal.split(".");
  const digits = whole.padStart(3, "0") + fraction;
  const cut = digits.length - fraction.length - 2;
  return `${digits.slice(0, cut)}.${digits.slice(cut)}`;
}

/**
 * Reads a figure exactly, as a decimal string, without floating point arithmetic.
 * Returns null when the text is not plainly a figure; the caller then keeps the words, never a guess.
 * Percent fields are fractions: 0.92, "0.92" and "92%" mean the same thing.
 */
export function parseFigure(field: NumericField, input: number | string): string | null {
  if (typeof input === "number" && !Number.isFinite(input)) throw new PipelineError("INVALID", `${FIELD_LABELS[field]} is not a figure.`);
  const text = String(input).trim();
  const match = /^(-)?(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|SF|sq\.? ?ft\.?|ft|')?$/i.exec(text);
  if (!match) return null;
  const [, minus, dollar, whole = "", fraction = "", unit] = match;
  if (dollar && field !== "price") return null;
  if (unit === "%" && !PERCENT.has(field)) return null;
  if (unit && unit !== "%" && field !== (/^(ft|')$/i.test(unit) ? "clear_height_ft" : "size_sf")) return null;
  let value = whole.replaceAll(",", "") + fraction;
  if (unit === "%") value = shiftTwoPlaces(value);
  else if (PERCENT.has(field) && Number(value) > 1)
    throw new PipelineError("INVALID", `${FIELD_LABELS[field]} must be a fraction such as 0.92, or a percent written with its sign such as "92%".`);
  return (minus ?? "") + value;
}
