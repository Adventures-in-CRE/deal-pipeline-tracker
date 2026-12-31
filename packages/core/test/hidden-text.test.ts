import { afterAll, describe, expect, test } from "vitest";
import { cleanLine, cleanLines } from "../src/text.ts";
import { AGENT, connect, goodDeal, alex } from "./helpers.ts";

const db = connect(5);
afterAll(() => db.close());
const BIDI = "\u202Elive\u202C", ZERO = "Ce\u200Bdar", BOM = "\uFEFFPark";
const HIDDEN = /[\u200B-\u200F\u061C\u202A-\u202E\u2060-\u206F\uFEFF]/;
const add = async (who: typeof AGENT, input = goodDeal()) => {
  const r = await (who.type === "agent" ? db.agent : db.human).proposeDeal(who, input);
  if (r.outcome !== "created") throw new Error("setup");
  return r.dealId;
};

describe("hidden characters", () => {
  test.each([["the agent", AGENT], ["a person", alex]])("are removed from everything %s writes", async (_who, who) => {
    const p = who.type === "agent" ? db.agent : db.human;
    const dirty = `${BIDI} ${ZERO} ${BOM}`, clean = "live Cedar Park";
    const said = (...fields: string[]) => [`Hidden characters were removed from ${new Intl.ListFormat("en-US").format(fields)}. Check that it still reads as intended.`];
    const added = await p.proposeDeal(who, { ...goodDeal(), name: dirty, source: dirty, notes: `${dirty}\r\nline two`, deadlines: [{ label: dirty, dueOn: "2027-01-05" }] });
    if (added.outcome !== "created") throw new Error("setup");
    expect(added.warnings).toEqual(said("the deal name", "the source", "the notes", "the deadline name"));
    const id = added.dealId;
    const facts = await p.updateFacts(who, { dealId: id, source: dirty, sourceDate: "2026-12-02", facts: [{ field: "price", value: dirty }, { field: "address", street: `${Date.now()} ${dirty}`, city: dirty, state: "T\u200BX" }] });
    expect(facts.warnings).toEqual(expect.arrayContaining(said("the source", "a value", "the address")));
    expect((await p.addNote(who, { dealId: id, body: dirty, source: dirty })).warnings).toEqual(said("the note", "the source"));
    const q = await p.addQuestion(who, { dealId: id, question: dirty });
    expect(q.warnings).toEqual(said("the question"));
    expect((await p.answerQuestion(who, { questionId: q.id, answer: dirty })).warnings).toEqual(said("the answer"));
    expect((await p.addDeadline(who, { dealId: id, label: dirty, dueOn: "2027-01-06", source: "x" })).warnings).toEqual(said("the deadline name"));
    expect((await p.requestMove(who, { dealId: id, target: "Passed", reason: dirty })).warnings).toEqual(said("the reason"));
    expect((await p.renameDeal(who, { dealId: id, name: `${dirty} 2` })).warnings).toEqual(said("the deal name"));
    expect((await db.human.moveDeal(alex, { dealId: id, to: "Passed", note: dirty })).warnings).toEqual(said("the note"));
    expect((await p.addNote(who, { dealId: id, body: "Plain\r\ntext, Café" })).warnings).toEqual([]);
    const deal = await db.human.getDeal(alex, id);
    expect(deal).toMatchObject({ name: `${clean} 2`, source: clean, notes: expect.arrayContaining([expect.objectContaining({ body: `${clean}\nline two` })]) });
    expect(JSON.stringify([deal, await db.human.getHistory(alex, { dealId: id, limit: 200 })])).not.toMatch(HIDDEN);
  });

  test("cannot hide a repeated address from the duplicate check", async () => {
    await add(AGENT, goodDeal({ address: { street: "8100 Cedar Bend Dr" } }));
    for (const street of ["8100 Ced\u200Bar Bend Dr", "8\u2060100 Cedar Bend Dr", "\u202A8100 Cedar Bend Dr\u202C", "8100 Cedar\u00AD Bend Dr", "8100 Ced\u200Car Bend Dr", "8100 Ced\u200Dar Bend Dr"])
      expect((await db.agent.proposeDeal(AGENT, goodDeal({ name: "Again", address: { street } }))).outcome).toBe("held");
  });

  test("a held listing's name is clean on the hold and in history, even from raw SQL", async () => {
    const id = await add(AGENT);
    await db.raw.agent.query("insert into app.duplicate_holds (matched_deal_id, proposal) values ($1, $2)", [id, JSON.stringify({ name: BIDI, source: ZERO })]);
    expect((await db.human.getDeal(alex, id)).duplicates[0]).toMatchObject({ name: "live", source: "Cedar" });
    const { rows } = await db.raw.owner.query("select proposal from app.duplicate_holds where matched_deal_id = $1", [id]);
    expect(rows[0].proposal).toEqual({ name: "live", source: "Cedar" });
    expect((await db.human.getHistory(alex, { dealId: id, limit: 1 }))[0]).toMatchObject({ action: "duplicate_held", newValue: "live", source: "Cedar" });
  });

  test("are removed by Postgres when the server is bypassed", async () => {
    const { rows } = await db.raw.agent.query("insert into app.deals (name, received_on, source) values ($1, '2026-12-01', $1) returning id, name, source", [BIDI]);
    expect(rows[0]).toMatchObject({ name: "live", source: "live" });
    const id = rows[0].id;
    await db.raw.agent.query("update app.deals set name = $2 where id = $1", [id, ZERO]);
    await db.raw.agent.query("insert into app.stage_requests (deal_id, target_stage, reason) values ($1, 'LOI', $2)", [id, BIDI]);
    await db.raw.agent.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) values ($1, 'address', $2, 'Austin', 'TX', $3, '2026-12-01')", [id, "8200 Ced\u200Bar St", ZERO]);
    expect(await db.human.getDeal(alex, id)).toMatchObject({ name: "Cedar", facts: { address: "8200 Cedar St, Austin, TX" }, requests: [{ reason: "live" }] });
    await expect(db.raw.agent.query("insert into app.facts (deal_id, field, street, city, state, source, source_date) select id, 'address', $1, 'Austin', 'TX', 'x', '2026-12-01' from app.deals where id = $2",
      ["82\u200B00 Cedar St", (await db.raw.agent.query("insert into app.deals (name, received_on, source) values ('Second', '2026-12-01', 'x') returning id")).rows[0].id])).rejects.toMatchObject({ code: "DP004" });
  });

  test("the server and Postgres remove exactly the same characters", async () => {
    const all: string[] = [];
    for (let c = 1; c <= 0x10ffff; c++) if (c < 0xd800 || c > 0xdfff) all.push(String.fromCodePoint(c));
    const joiners = ["a\u200Cb", "می\u200Cخواهم", "क्\u200Dष", "\u200Cمی\u200C", "م\u200C\u200Cی", "a\u200Cم", "क\u200D", "👩\u200D💻", "ខ\u200Cគ"].join("|");
    for (const text of [joiners, ...Array.from({ length: Math.ceil(all.length / 50_000) }, (_, n) => all.slice(n * 50_000, (n + 1) * 50_000).join(""))]) {
      const { rows } = await db.raw.owner.query("select app.clean_text($1, true) as many, app.clean_text($1, false) as one", [text]);
      expect(rows[0].many === cleanLines(text), text.slice(0, 5)).toBe(true);
      expect(rows[0].one === cleanLine(text), text.slice(0, 5)).toBe(true);
    }
  });

  test("ordinary text is untouched: accents, other scripts, emoji, punctuation", () => {
    for (const s of ["Café Peña №5", "Übergröße – 50% “quoted”", "北京 工业园", "حديقة صناعية", "שלום", "می\u200Cخواهم", "क्\u200Dष", "Roof ✔️ 👍", "$8,450,000 @ 6.8%"]) expect(cleanLine(s)).toBe(s);
  });

  test("a name or source with nothing left is refused, by the server and by Postgres", async () => {
    const empty = "\u200B\u202E\uFEFF ";
    await expect(db.agent.proposeDeal(AGENT, { ...goodDeal(), name: empty })).rejects.toMatchObject({ message: "Deal name cannot be blank." });
    await expect(db.agent.proposeDeal(AGENT, { ...goodDeal(), source: empty })).rejects.toMatchObject({ message: "Source cannot be blank." });
    for (const [name, source] of [[empty, "x"], ["x", empty]])
      await expect(db.raw.agent.query("insert into app.deals (name, received_on, source) values ($1, '2026-12-01', $2)", [name, source])).rejects.toMatchObject({ code: "23514" });
  });

  test("text stored before this rule reads clean everywhere, without being rewritten or renamed", async () => {
    const id = await add(AGENT);
    await db.raw.owner.query("alter table app.deals disable trigger a_clean_text");
    await db.raw.owner.query("update app.deals set name = $2 where id = $1", [id, BIDI]);
    await db.raw.owner.query("alter table app.deals enable trigger a_clean_text");
    const request = await db.agent.requestMove(AGENT, { dealId: id, target: "LOI", reason: "x" });
    expect([request.dealName, request.snapshot.name, (await db.human.getDeal(alex, id)).name]).toEqual(["live", "live", "live"]);
    await db.human.decideRequest(alex, { requestId: request.id, decision: "approved", seenKeyVersion: request.keyVersion });
    expect((await db.raw.owner.query("select name from app.deals where id = $1", [id])).rows[0].name).toBe(BIDI);
    expect((await db.human.renameDeal(alex, { dealId: id, name: "Live Park" })).name).toBe("Live Park");
  });
});

describe("messages people can act on", () => {
  const id = "00000000-0000-4000-8000-000000000000";
  const deal = goodDeal();
  test.each<[string, () => Promise<unknown>, string]>([
    ["a long note", async () => db.agent.addNote(AGENT, { dealId: id, body: "x".repeat(10001) }), "Notes can be up to 10,000 characters."],
    ["a blank note", async () => db.agent.addNote(AGENT, { dealId: id, body: " \u200B " }), "Notes cannot be blank."],
    ["a long name", async () => db.agent.proposeDeal(AGENT, { ...deal, name: "x".repeat(201) }), "Deal name can be up to 200 characters."],
    ["a missing name", async () => db.agent.proposeDeal(AGENT, { ...deal, name: undefined as never }), "Deal name must be given as text."],
    ["a bad date", async () => db.agent.proposeDeal(AGENT, { ...deal, receivedOn: "Jan 5" }), "Date received must be a date written like 2026-12-31."],
    ["a fact with no value", async () => db.agent.proposeDeal(AGENT, { ...deal, facts: [deal.facts[0]!, { field: "price" } as never] }), "Fact 2: Value is missing or is not the right kind of value."],
    ["an unknown fact", async () => db.agent.proposeDeal(AGENT, { ...deal, facts: [{ field: "noi", value: 1 } as never] }), "Fact 1: this is not a fact the pipeline records."],
    ["a stage that does not exist", async () => db.agent.moveDeal(AGENT, { dealId: id, to: "Signed" as never }), "The new stage must be one of: New, Screening, Underwriting, LOI, Under Contract, Closed, Passed."],
    ["a bad deal id", async () => db.agent.getDeal(AGENT, "7"), "The id is not a valid reference."],
    ["an extra field", async () => db.agent.addNote(AGENT, { dealId: id, body: "x", actor: "Alex" } as never), '"actor" is not a field that can be sent here.'],
  ])("%s", async (_what, act, message) => { await expect(act()).rejects.toMatchObject({ code: "INVALID", message }); });
});
