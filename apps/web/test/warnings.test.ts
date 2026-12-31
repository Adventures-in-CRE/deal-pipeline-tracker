import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { read, send } from "../src/api.ts";
import { carry, current, dismiss, pageOpened } from "../src/warnings.ts";

const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));
beforeEach(dismiss);
afterEach(() => vi.unstubAllGlobals());

test("every save shows its warnings once, and a later clean save leaves them", async () => {
  answer({ id: "n", warnings: ["Hidden characters were removed from the note."] });
  await send("/api/deals/d/notes", { body: "x" });
  await send("/api/deals/d/notes", { body: "x" });
  answer({ deal: {}, warnings: [] });
  await send("/api/deals/d/facts");
  answer({ ok: true });
  await send("/api/deadlines/1/done");
  expect(current()).toEqual(["Hidden characters were removed from the note."]);
  answer({ warnings: ["Price was kept as the source's words."] });
  await send("/api/deals/d/facts");
  expect(current()).toHaveLength(2);
  dismiss();
  expect(current()).toEqual([]);
});
test("reading a page or a refused save warns of nothing", async () => {
  answer({ warnings: ["x"] });
  await read("/api/deals/d");
  answer({ error: { code: "INVALID", message: "No." }, warnings: ["x"] }, 400);
  await expect(send("/api/deals")).rejects.toThrow("No.");
  expect(current()).toEqual([]);
});
test("leaving the page clears warnings, except those carried from adding a deal", async () => {
  answer({ warnings: ["The address has no street."] });
  await send("/api/deals");
  carry();
  pageOpened();
  expect(current()).toEqual(["The address has no street."]);
  pageOpened();
  expect(current()).toEqual([]);
});
