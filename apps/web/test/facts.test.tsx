import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { Gate, keepFigure, PAUSE_MS, sendDecision, type Deal, type Fact } from "../src/api.ts";
import { FactForm } from "../src/pages/FactForm.tsx";

// The page title reads the address once, when its file loads.
vi.hoisted(() => { Object.assign(globalThis, { location: { pathname: "/" } }); });
afterEach(() => vi.unstubAllGlobals());
test("settling a conflict sends the chosen figure and what was on screen, never a date", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  await keepFigure({ id: "d", facts: { size_sf: "53,600 SF or 58,000 SF" } }, { id: "2", field: "size_sf" });
  const [path, init] = fetch.mock.calls[0]!;
  expect(path).toBe("/api/deals/d/facts/2/keep");
  expect(JSON.parse(String(init?.body))).toEqual({ seenValues: { size_sf: "53,600 SF or 58,000 SF" } });
});
test("the source date starts blank and is required", () => {
  const deal = { id: "d", facts: { price: "$9,300,000" }, pendingRequests: 0 } as unknown as Deal;
  const html = renderToStaticMarkup(<FactForm deal={deal} field="price" refresh={async () => {}} onDone={() => {}} onCancel={() => {}} />);
  const input = /<input[^>]*type="date"[^>]*>/.exec(html)?.[0];
  expect(input).toContain("required");
  expect(input).toContain('value=""');
});
test("setting a basis starts with none chosen, and one must be picked", () => {
  const deal = { id: "d", facts: { cap_rate: "6.2%" }, pendingRequests: 0 } as unknown as Deal;
  const html = renderToStaticMarkup(<FactForm deal={deal} field="cap_rate" confirm={{ id: "1", field: "cap_rate", value: "0.062" } as Fact} refresh={async () => {}} onDone={() => {}} onCancel={() => {}} />);
  const select = /<select.*?<\/select>/.exec(html)?.[0];
  expect(select).toMatch(/^<select[^>]*required/);
  expect(select).toMatch(/<option value="" disabled="" selected="">Select basis/);
  expect(select).not.toContain("Not stated");
});

const seen = { id: "d", notes: [{ id: "a" }] as Deal["notes"] };
const decide = async (latest: () => Response) => {
  const calls: string[] = [], refresh = vi.fn(async () => {});
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${path}`); return init?.method === "POST" ? new Response("{}") : latest(); });
  const error = await sendDecision(seen, refresh, "/api/requests/r/decision", { decision: "approved" }).then(() => null, (e: unknown) => e);
  return { calls, refreshed: refresh.mock.calls.length, error };
};
test("with no new note, one tap sends the decision", async () => {
  expect(await decide(() => new Response(JSON.stringify({ notes: [{ id: "a" }] })))).toEqual({ calls: ["GET /api/deals/d", "POST /api/requests/r/decision"], refreshed: 0, error: null });
});
test("a note that was not on screen stops the decision and is shown first", async () => {
  const { calls, refreshed, error } = await decide(() => new Response(JSON.stringify({ notes: [{ id: "b" }, { id: "a" }] })));
  expect(calls).toEqual(["GET /api/deals/d"]);
  expect(refreshed).toBe(1);
  expect(error).toMatchObject({ code: "NEW_NOTE", message: "A note was added while you were deciding." });
});
test("if the deal cannot be refreshed, nothing is sent", async () => {
  const { calls, error } = await decide(() => { throw new TypeError("offline"); });
  expect(calls).toEqual(["GET /api/deals/d"]);
  expect(error).toMatchObject({ code: "OFFLINE" });
});
test("a hurried second click that lands after the refresh does not count as deciding again", async () => {
  vi.useFakeTimers();
  try {
    let onScreen: Deal["notes"] = seen.notes;
    const latest = [{ id: "b" }, { id: "a" }] as Deal["notes"], sent: string[] = [], gate = new Gate();
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (init?.method === "POST") { sent.push(path); return new Response("{}"); }
      await new Promise((r) => setTimeout(r, 80));
      return new Response(JSON.stringify({ notes: latest }));
    });
    const click = () => gate.pass(async () => { await sendDecision({ id: "d", notes: onScreen }, async () => { onScreen = latest; }, "/decision", {}); });
    const first = click();
    await vi.advanceTimersByTimeAsync(200);
    expect(await first).toMatchObject({ code: "NEW_NOTE" });
    expect(onScreen).toBe(latest);
    expect(await click()).toBe(false);
    await vi.advanceTimersByTimeAsync(PAUSE_MS - 200);
    expect(await click()).toBe(false);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    const deliberate = click();
    await vi.advanceTimersByTimeAsync(100);
    expect(await deliberate).toBeUndefined();
    expect(sent).toEqual(["/decision"]);
  } finally { vi.useRealTimers(); }
});
test("other refusals and ordinary decisions do not pause the next tap", async () => {
  const gate = new Gate(), done = vi.fn(async () => {});
  expect(await gate.pass(async () => { throw new Error("x"); })).toMatchObject({ code: "INTERNAL" });
  expect(await gate.pass(done)).toBeUndefined();
  expect(await gate.pass(done)).toBeUndefined();
  expect(done).toHaveBeenCalledTimes(2);
});
