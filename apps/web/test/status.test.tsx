import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Router } from "wouter";
import type { DealSummary, Hold } from "../src/api.ts";
import { NewNotes } from "../src/pages/Review.tsx";
import { DuplicateRows } from "../src/pages/Status.tsx";
import { StageTrack } from "../src/ui.tsx";

vi.hoisted(() => { Object.assign(globalThis, { location: { pathname: "/" } }); });

test("a held listing's name and figures never lead a row", () => {
  const deal = { id: "d", name: "Cedar Bend Business Park", stage: "New", daysInStage: 30, stuck: true, issues: [], flags: [], pendingDuplicates: 2, facts: { price: "$8,700,000", cap_rate: "6.6%", size_sf: "62,400 SF", leased: "92%" } } as unknown as DealSummary;
  const hold = (name: string, price: string) => ({ id: name, name, readable: true, facts: [{ field: "price", shown: price, differs: true, basis: null }] }) as unknown as Hold;
  const html = renderToStaticMarkup(<Router ssrPath="/"><table><tbody><DuplicateRows deal={deal} holds={[hold("Cedar Bend Industrial", "$8,450,000"), hold("Cedar Flex", "$8,500,000")]} /></tbody></table></Router>);
  const rows = [...html.matchAll(/<tr.*?<\/tr>/g)].map((r) => r[0].replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatch(/^\|Cedar Bend Business Park\|.*\|New\|\$8,700,000\|6\.6%\|62,400\|92%\|Stuck\| \|30\|/);
  expect(rows[0]).not.toMatch(/Industrial|Cedar Flex|8,450,000|8,500,000/);
  expect(rows[1]).toMatch(/^\|Possible duplicate: \|Cedar Bend Industrial\|, \$8,450,000\|/);
  expect(rows[2]).toMatch(/^\|Possible duplicate: \|Cedar Flex\|, \$8,500,000\|/);
});

test("the stage bar marks one current step, and says in words which stage was asked for", () => {
  const steps = (html: string) => [...html.matchAll(/<li[^>]*>.*?<\/li>/g)].map((l) => l[0]);
  const text = (l: string) => l.replace(/<[^>]+>/g, "");
  const asking = steps(renderToStaticMarkup(<StageTrack stage="Underwriting" target="LOI" />));
  expect(asking.filter((l) => l.includes('aria-current="step"')).map(text)).toEqual(["Underwriting"]);
  expect(asking.map(text)).toContain("LOI (requested)");
  const decided = steps(renderToStaticMarkup(<StageTrack stage="LOI" />));
  expect(decided.filter((l) => l.includes('aria-current="step"')).map(text)).toEqual(["LOI"]);
  expect(decided.join()).not.toContain("requested");
});

test("a note added since the request says who, when and where from, and no notes show nothing", () => {
  const note = { id: "n", body: "Roof leak found.", source: "Broker call", by: "AI analyst", byType: "agent", at: "2026-12-31T20:00:00Z" } as const;
  const text = renderToStaticMarkup(<NewNotes title="Notes Since Request" notes={[note]} />).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  expect(text).toMatch(/^\|Notes Since Request\|Roof leak found\.\|Broker call\|\. \|?AI analyst\|?, \|?Dec 31/);
  expect(renderToStaticMarkup(<NewNotes title="Notes Since Request" notes={[]} />)).toBe("");
});
