import { z } from "zod";
import type { FactInput, ProposeDealInput } from "./schemas.ts";
import type { Pipeline } from "./service.ts";
import type { Actor, ProposeResult } from "./types.ts";

const cell = z.union([z.number(), z.string()]).nullable();
const sampleFile = z.object({
  deals: z.array(z.object({
    source_row: z.number(), "Deal Name": z.string(), Address: z.string().nullable(), City: z.string().nullable(), State: z.string().nullable(),
    "Size (SF)": cell, Suites: cell, Leased: cell, "Year Built": cell, "Clear Height (ft)": cell, "Asking Price": cell, "Cap Rate": cell,
    Source: z.string(), "Date Received": z.iso.date(), Notes: z.string().nullable(),
  })),
});
export type SampleRow = z.output<typeof sampleFile>["deals"][number];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Offers due January 29" with no year means the next January 29 after the listing arrived. */
function offersDue(notes: string, received: string): string | null {
  const m = new RegExp(`\\bOffers due (${MONTHS.join("|")}) (\\d{1,2})\\b`).exec(notes);
  if (!m) return null;
  const monthDay = `${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  const year = Number(received.slice(0, 4));
  return `${received.slice(5) <= monthDay ? year : year + 1}-${monthDay}`;
}

/**
 * Turns one spreadsheet row into a proposal. Two plain sentence shapes in the notes are read as data:
 * a rent roll total that disagrees with the size, and an offer date. Nothing else in the notes has any effect.
 */
export function toProposal(row: SampleRow): ProposeDealInput {
  const facts: FactInput[] = [{ field: "address", street: row.Address, city: row.City, state: row.State }];
  const rentRoll = /\bFlyer says ([\d,]+) SF\. Rent roll adds up to ([\d,]+) SF\b/.exec(row.Notes ?? "");
  const add = (field: Exclude<FactInput["field"], "address">, value: number | string | null) => {
    if (value === null) return;
    const flyer = field === "size_sf" && rentRoll;
    facts.push({ field, value, ...(flyer ? { source: `Flyer, ${row.Source.toLowerCase()}` } : {}) });
    if (flyer) facts.push({ field, value: rentRoll[2]!, relation: "conflicts", source: `Rent roll, ${row.Source.toLowerCase()}` });
  };
  add("size_sf", row["Size (SF)"]);
  add("suites", row.Suites);
  add("leased", row.Leased);
  add("year_built", row["Year Built"]);
  add("clear_height_ft", row["Clear Height (ft)"]);
  add("price", row["Asking Price"]);
  add("cap_rate", row["Cap Rate"]);
  const due = offersDue(row.Notes ?? "", row["Date Received"]);
  return {
    name: row["Deal Name"], receivedOn: row["Date Received"], source: row.Source, facts, notes: row.Notes,
    deadlines: due ? [{ label: "Offers due", dueOn: due }] : [],
  };
}

/** Imports rows in order. Rows already imported are skipped, so it is safe to rerun. */
export async function importSamples(pipeline: Pipeline, actor: Actor, file: unknown): Promise<{ name: string; result: ProposeResult | "skipped" }[]> {
  const { deals } = sampleFile.parse(file);
  const out: { name: string; result: ProposeResult | "skipped" }[] = [];
  const known = new Set((await pipeline.searchDeals(actor, { limit: 500 })).map((d) => `${d.name}|${d.receivedOn}`));
  for (const status of ["pending", "merged", "kept_existing", "separate"] as const)
    for (const h of await pipeline.listDuplicates(actor, status)) known.add(`${h.name}|${h.receivedOn}`);
  for (const row of deals) {
    const name = row["Deal Name"];
    out.push({ name, result: known.has(`${name}|${row["Date Received"]}`) ? "skipped" : await pipeline.proposeDeal(actor, toProposal(row)) });
  }
  return out;
}
