import { readFile } from "node:fs/promises";
import pg from "pg";
import { inject } from "vitest";
import { AGENT, createPipeline, person, system, type FactInput, type ProposeDealInput } from "../src/index.ts";

export const alex = person("alex@example.com");
export const sam = person("sam@example.com");
export const loader = system("sample import");
export { AGENT };

export function connect(index: number) {
  const urls = inject("databases")[index]!;
  const human = createPipeline({ connectionString: urls.human, poolSize: 6 });
  const agent = createPipeline({ connectionString: urls.agent, poolSize: 6 });
  const owner = createPipeline({ connectionString: urls.owner, poolSize: 2 });
  const raw = { human: new pg.Pool({ connectionString: urls.human }), agent: new pg.Pool({ connectionString: urls.agent }), owner: new pg.Pool({ connectionString: urls.owner }) };
  return { urls, human, agent, owner, raw, close: () => Promise.all([human.close(), agent.close(), owner.close(), raw.human.end(), raw.agent.end(), raw.owner.end()]) };
}

export const samples = async () => JSON.parse(await readFile(new URL("../../../data/sample-deals.json", import.meta.url), "utf8")) as unknown;

let street = 100;
type Overrides = Partial<Record<Exclude<FactInput["field"], "address">, number | string | null>> & { basis?: "in_place" | "pro_forma"; address?: { street?: string; city?: string; state?: string }; name?: string };
/** A deal that passes every check unless a value is overridden. null leaves the fact out. */
export function goodDeal({ basis, address, name, ...o }: Overrides = {}): ProposeDealInput {
  const values = { size_sf: 50000, suites: 10, leased: 0.9, year_built: 2000, clear_height_ft: 18, price: 8000000, cap_rate: 0.07, ...o };
  return {
    name: name ?? `Deal ${street}`, receivedOn: "2026-12-01", source: "Broker email",
    facts: [
      { field: "address", street: `${street++} Test Way`, city: "Austin", state: "TX", ...address },
      ...Object.entries(values).filter(([, v]) => v !== null).map(([field, value]) => ({ field, value, ...(field === "cap_rate" && basis ? { basis } : {}) }) as FactInput),
    ],
  };
}
