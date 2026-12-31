import type { z } from "zod";
import { Database, type PipelineOptions, type Tx } from "./db.ts";
import { PipelineError } from "./errors.ts";
import * as s from "./schemas.ts";
import { cleanLine, cleanLines, hiddenTextWarnings, plainMessage } from "./text.ts";
import type {
  Actor, BuyBoxCheck, BuyBoxResult, Deadline, DealDetail, DealSummary, DuplicateHold, Fact, HistoryEntry,
  MondaySummary, Note, OpenQuestion, Person, ProposeResult, StageRequest, Warned,
} from "./types.ts";
import { FIELD_LABELS, GATED_STAGES, parseFigure, type FactField, type Stage } from "./values.ts";

type ParsedFact = z.output<typeof s.factInput>;
interface FactRow {
  field: FactField; valueNum: string | null; street: string | null; city: string | null; state: string | null;
  text: string | null; basis: "in_place" | "pro_forma" | "unstated" | null; relation: string; source: string; sourceDate: string;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new PipelineError("INVALID", plainMessage(result.error.issues[0]!));
}

/** Adds what the caller should be told about their input to the result of a write. */
const withWarnings = async <T>(input: unknown, work: Promise<T>): Promise<T & Warned> => ({ ...(await work), warnings: hiddenTextWarnings(input) });

const isGated = (stage: string) => (GATED_STAGES as readonly string[]).includes(stage);

function toRow(fact: ParsedFact, source: string, sourceDate: string, warnings: string[]): FactRow {
  const base = { source: fact.source ?? source, sourceDate: fact.sourceDate ?? sourceDate };
  if (fact.field === "address")
    return { ...base, field: "address", valueNum: null, street: fact.street || null, city: fact.city || null, state: fact.state || null, text: fact.text || null, basis: null, relation: "replaces" };
  const valueNum = parseFigure(fact.field, fact.value);
  if (valueNum === null)
    warnings.push(`${FIELD_LABELS[fact.field]}: "${fact.value}" is not a figure. It was kept as the source's words and the value stays unknown.`);
  return {
    ...base, field: fact.field, valueNum, street: null, city: null, state: null,
    text: valueNum === null ? String(fact.value) : null, basis: valueNum === null ? null : (fact.basis ?? null), relation: fact.relation,
  };
}

async function insertFacts(tx: Tx, dealId: string, rows: FactRow[]): Promise<void> {
  for (const f of rows)
    await tx.query(
      `insert into app.facts (deal_id, field, value_num, street, city, state, raw_text, basis, source, source_date, relation)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [dealId, f.field, f.valueNum, f.street, f.city, f.state, f.text, f.basis, f.source, f.sourceDate, f.relation]);
}

// ---------- Reading ----------
const SUMMARY = `
  select d.id, d.name, d.stage, d.received_on as "receivedOn", d.source, d.key_version as "keyVersion", d.buy_box_result as "buyBox",
    d.created_by_name as "createdBy", d.key_facts as "keyFacts",
    (app.today() - (d.stage_entered_at at time zone app.business_time_zone())::date)::int as "daysInStage",
    coalesce((select jsonb_agg(jsonb_build_object('label', c.label, 'result', c.result, 'valueUsed', c.value_used, 'reason', c.reason) order by c."position")
      from app.buy_box_checks c where c.deal_id = d.id and c.result <> 'pass'), '[]') as issues,
    coalesce((select jsonb_agg(c.flag order by c."position") from app.buy_box_checks c where c.deal_id = d.id and c.flag is not null), '[]') as flags,
    (select jsonb_build_object('label', x.label, 'dueOn', x.due_on) from app.deadlines x
      where x.deal_id = d.id and x.status = 'open' order by x.due_on, x.id limit 1) as "nextDeadline",
    (select count(*)::int from app.stage_requests r where r.deal_id = d.id and r.status = 'pending') as "pendingRequests",
    (select count(*)::int from app.duplicate_holds h where h.matched_deal_id = d.id and h.status = 'pending') as "pendingDuplicates"
  from app.deals d`;
const STUCK_DAYS = 14;
const NEW_DAYS = 7;

type SummaryRow = Omit<DealSummary, "stuck" | "facts"> & { keyFacts: Record<string, { shown: string }[]>; createdBy: string };
function toSummary({ keyFacts, createdBy: _createdBy, ...row }: SummaryRow): DealSummary {
  return {
    ...row,
    stuck: row.daysInStage >= STUCK_DAYS && row.stage !== "Closed" && row.stage !== "Passed",
    facts: Object.fromEntries(Object.entries(keyFacts).map(([field, values]) => [field, values.map((v) => v.shown).join(" or ")])),
  };
}

const REQUEST = `
  select r.id, r.deal_id as "dealId", d.name as "dealName", d.stage as "dealStage", r.target_stage as target, r.reason, r.status,
    r.status_reason as "statusReason", r.status_at as "statusAt", r.from_stage as "fromStage", r.key_version as "keyVersion", r.snapshot,
    r.requested_by_name as "requestedBy", r.requested_by_type as "requestedByType", r.requested_at as "requestedAt",
    x.decided_by_name as "decidedBy", x.decided_at as "decidedAt"
  from app.stage_requests r join app.deals d on d.id = r.deal_id left join app.stage_decisions x on x.request_id = r.id`;

const HOLD = `
  select h.id, h.matched_deal_id as "matchedDealId", d.name as "matchedDealName", d.stage as "matchedDealStage", d.key_version as "matchedKeyVersion",
    d.key_facts as "keyFacts", h.status, h.proposal, h.proposed_by_name as "proposedBy", h.proposed_at as "proposedAt",
    h.decided_by_name as "decidedBy", h.decided_at as "decidedAt", h.note
  from app.duplicate_holds h join app.deals d on d.id = h.matched_deal_id`;

type HoldRow = Omit<DuplicateHold, "name" | "source" | "receivedOn" | "notes" | "facts" | "deadlines" | "readable">
  & { proposal: Record<string, unknown>; keyFacts: Record<string, { shown: string }[]> };

/** A held proposal is untrusted JSON, so it is validated again every time it is read. */
async function toHold(tx: Tx, { proposal, keyFacts, ...row }: HoldRow): Promise<DuplicateHold> {
  const parsed = s.proposeDealInput.safeParse(proposal);
  const text = (v: unknown, max: number) => (typeof v === "string" ? cleanLine(v).slice(0, max) : null);
  if (!parsed.success)
    return { ...row, name: text(proposal.name, 200) ?? "Unnamed listing", source: text(proposal.source, 300) ?? "Unknown", receivedOn: null, notes: text(proposal.notes, 2000), facts: [], deadlines: [], readable: false };
  const p = parsed.data;
  const facts: DuplicateHold["facts"] = [];
  let readable = true;
  try {
    for (const f of p.facts.map((x) => toRow(x, p.source, p.receivedOn, []))) {
      const { rows } = await tx.query<{ shown: string }>(
        `select case when $1 = 'address' then coalesce(nullif(concat_ws(', ', $2::text, $3::text, $4::text), ''), '"' || $5::text || '"')
           when $6::numeric is null then '"' || $5::text || '"'
           else app.fmt_fact($1, $6::numeric) || case $7::text when 'pro_forma' then ' (pro forma)' when 'in_place' then ' (in-place)' else '' end end as shown`,
        [f.field, f.street, f.city, f.state, f.text, f.valueNum, f.basis]);
      const shown = rows[0]!.shown;
      const current = keyFacts[f.field]?.map((v) => v.shown).join(" or ") ?? null;
      let differs = shown !== current;
      // "4100 Cedar Bend Drive, Ft. Worth" is the same address as "4100 Cedar Bend Dr, Fort Worth".
      if (f.field === "address" && differs) {
        const same = await tx.query<{ same: boolean }>(
          "select app.property_key($1,$2,$3) is not distinct from property_key as same from app.deals where id = $4", [f.street, f.city, f.state, row.matchedDealId]);
        differs = !same.rows[0]?.same;
      }
      facts.push({ field: f.field, shown, basis: f.field === "cap_rate" && f.valueNum !== null ? (f.basis ?? "unstated") : null, current, differs, source: f.source, sourceDate: f.sourceDate });
    }
  } catch (error) {
    if (!(error instanceof PipelineError)) throw error;
    readable = false;
  }
  return { ...row, name: p.name, source: p.source, receivedOn: p.receivedOn, notes: p.notes ?? null, facts, deadlines: p.deadlines, readable };
}
async function holds(tx: Tx, where: string, params: unknown[]): Promise<DuplicateHold[]> {
  const { rows } = await tx.query<HoldRow>(`${HOLD} where ${where} order by h.proposed_at, h.id`, params);
  const out: DuplicateHold[] = [];
  for (const row of rows) out.push(await toHold(tx, row));
  return out;
}

const GENERIC = new Set("BUSINESS COMMERCE COMMERCIAL INDUSTRIAL PARK CENTER CENTRE COURT TRADE FLEX DISTRIBUTION WORKSHOPS SMALL BAY BAYS THE AT OF AND I II III IV V PHASE BUILDING WAREHOUSE".split(" "));
const distinctive = (name: string) => new Set(name.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length > 1 && !GENERIC.has(w)));

/** Says plainly when the duplicate check could not run, or only partly ran. */
async function duplicateCheckWarnings(tx: Tx, address: FactRow | undefined): Promise<string[]> {
  const { rows } = await tx.query<{ numbered: boolean; otherLetters: boolean }>(
    `select app.normalize_street($1) is not null as numbered, app.has_other_letters($1) or app.has_other_letters($2) as "otherLetters"`,
    [address?.street ?? null, address?.city ?? null]);
  const { numbered, otherLetters } = rows[0]!;
  const letters = otherLetters ? ["The address has letters from another alphabet, so it could only be partly checked for duplicates. Retype it in plain letters if you can."] : [];
  if (!numbered)
    return [...letters, `The address has no ${address?.street ? "street number" : "street"}, so it could not be checked for duplicates.`];
  const missing = [address?.city ? "" : "city", address?.state ? "" : "state"].filter(Boolean);
  return [...letters, ...(missing.length ? [`The address has no ${missing.join(" or ")}, so it could only be partly checked for duplicates.`] : [])];
}

/** Locks the deal, then refuses if a value has changed since the caller read it. */
async function assertSeen(tx: Tx, dealId: string, seenValues: Partial<Record<FactField, string | null>>): Promise<void> {
  const { rows } = await tx.query<{ keyFacts: Record<string, { shown: string }[]> }>(
    `select key_facts as "keyFacts" from app.deals where id = $1 for no key update`, [dealId]);
  if (!rows[0]) throw new PipelineError("NOT_FOUND", "Deal not found.");
  for (const [field, seen] of Object.entries(seenValues)) {
    const now = rows[0].keyFacts[field]?.map((v) => v.shown).join(" or ") ?? null;
    if (now !== (seen === null ? null : cleanLines(seen)))
      throw new PipelineError("STALE", `${FIELD_LABELS[field as FactField]} was changed to ${now ?? "unknown"} after you opened it. Nothing was saved. Check the new value, then save again if yours is right.`);
  }
}

export function createPipeline(options: PipelineOptions) {
  const db = new Database(options);

  /** Holds a listing for a person, or returns the identical hold already waiting. */
  async function hold(tx: Tx, matchedDealId: string, proposal: z.output<typeof s.proposeDealInput>, warnings: string[]): Promise<ProposeResult> {
    const json = JSON.stringify(proposal);
    const existing = await tx.query<{ id: string }>(
      "select id from app.duplicate_holds where matched_deal_id = $1 and status = 'pending' and md5(proposal::text) = md5($2::jsonb::text)", [matchedDealId, json]);
    const holdId = existing.rows[0]?.id
      ?? (await tx.query<{ id: string }>("insert into app.duplicate_holds (matched_deal_id, proposal) values ($1, $2) returning id", [matchedDealId, json])).rows[0]!.id;
    const { rows } = await tx.query<{ name: string }>("select name from app.deals where id = $1", [matchedDealId]);
    return { outcome: "held", holdId, matchedDealId, matchedDealName: rows[0]!.name, warnings };
  }

  async function createDeal(tx: Tx, p: z.output<typeof s.proposeDealInput>, rows: FactRow[], separateKey: string | null): Promise<{ id: string; buyBox: BuyBoxResult }> {
    const inserted = separateKey === null
      ? await tx.query<{ id: string }>("insert into app.deals (name, received_on, source) values ($1,$2,$3) returning id", [p.name, p.receivedOn, p.source])
      : await tx.query<{ id: string }>("insert into app.deals (name, received_on, source, separate_key) values ($1,$2,$3,$4) returning id", [p.name, p.receivedOn, p.source, separateKey]);
    const id = inserted.rows[0]!.id;
    await insertFacts(tx, id, rows);
    if (p.notes) await tx.query("insert into app.notes (deal_id, body, source) values ($1,$2,$3)", [id, p.notes, p.source]);
    for (const d of p.deadlines) await tx.query("insert into app.deadlines (deal_id, label, due_on, source) values ($1,$2,$3,$4)", [id, d.label, d.dueOn, p.source]);
    const { rows: result } = await tx.query<{ buy_box_result: BuyBoxResult }>("select buy_box_result from app.deals where id = $1", [id]);
    return { id, buyBox: result[0]!.buy_box_result };
  }

  async function getDealIn(tx: Tx, dealId: string): Promise<DealDetail> {
    const { rows } = await tx.query<SummaryRow>(`${SUMMARY} where d.id = $1`, [dealId]);
    const row = rows[0];
    if (!row) throw new PipelineError("NOT_FOUND", "Deal not found.");
    const factValues = (await tx.query<Fact>(
      `select f.id::text, f.field, trim_scale(f.value_num)::text as value, f.street, f.city, f.state, f.raw_text as text, f.basis, app.fact_text(f) as shown,
         f.source, f.source_date as "sourceDate", f.status = 'active' as active, f.actor_name as "recordedBy", f.created_at as "recordedAt"
       from app.facts f where f.deal_id = $1 order by f.id desc`, [dealId])).rows;
    const checks = (await tx.query<BuyBoxCheck>(
      `select check_key as key, label, rule, result, value_used as "valueUsed", reason, flag from app.buy_box_checks where deal_id = $1 order by "position"`, [dealId])).rows;
    const asked = (await tx.query<OpenQuestion>(
      `select id, question, status, answer, asked_by_name as "askedBy", asked_at as "askedAt", answered_by_name as "answeredBy"
       from app.open_questions where deal_id = $1 order by status = 'answered', asked_at`, [dealId])).rows;
    const address = factValues.find((f) => f.active && f.field === "address");
    // A match nobody has settled can only be between deals stored before the address rules caught it.
    const matching = address && (await tx.query<{ otherLetters: boolean; twin: string | null }>(
      `select app.has_other_letters($2) or app.has_other_letters($3) as "otherLetters",
         (select o.name from app.deals o where o.id = app.find_duplicate($2, $3, $4, d.id)
            and o.separate_key is distinct from o.property_key and d.separate_key is distinct from d.property_key) as twin
       from app.deals d where d.id = $1`, [dealId, address.street, address.city, address.state])).rows[0];
    const automatic = [
      ...checks.filter((c) => c.result === "needs_info" && c.reason && c.key !== "average_suite").map((c) =>
        c.reason!.startsWith("Sources disagree")
          ? `Which is right for ${c.label.toLowerCase()}: ${factValues.filter((f) => f.active && f.field === (c.key === "size" ? "size_sf" : c.key === "type" ? "suites" : c.key === "clear_height" ? "clear_height_ft" : c.key)).map((f) => `${f.shown} (${f.source})`).reverse().join(" or ")}?`
          : c.reason!),
      ...checks.filter((c) => c.flag === "Basis not confirmed").map(() => "Is the cap rate on in-place NOI? The source does not say."),
      ...(!address?.street || !/^\s*\d/.test(address.street) || !address.city || !address.state ? ["The address is incomplete, so duplicates cannot be fully checked."] : []),
      ...(matching?.otherLetters ? ["The address has letters from another alphabet, so duplicates cannot be fully checked."] : []),
      ...(matching?.twin ? [`The address matches ${matching.twin}. Is this the same property?`] : []),
    ].map((question): OpenQuestion => ({ id: null, question, status: "open", answer: null, askedBy: "Buy box", askedAt: null, answeredBy: null }));
    const deadlines = (await tx.query<Deadline>(
      `select id, deal_id as "dealId", label, due_on as "dueOn", source, status from app.deadlines where deal_id = $1 order by status = 'done', due_on, id`, [dealId])).rows;
    const notes = (await tx.query<Note>(
      `select id, body, source, actor_name as by, actor_type as "byType", created_at as at from app.notes where deal_id = $1 order by created_at desc, id`, [dealId])).rows;
    const requests = (await tx.query<StageRequest>(`${REQUEST} where r.deal_id = $1 order by r.requested_at desc, r.id`, [dealId])).rows;
    const duplicates = await holds(tx, "h.matched_deal_id = $1", [dealId]);
    const others = (await tx.query<{ id: string; name: string; stage: Stage; address: string | null; sameStreet: boolean | null }>(
      `select o.id, o.name, o.stage, o.key_facts -> 'address' -> 0 ->> 'shown' as address,
         regexp_replace(o.street_key, '^\\S+\\s', '') = regexp_replace(d.street_key, '^\\S+\\s', '')
           and o.city_key is not distinct from d.city_key and o.state_key is not distinct from d.state_key as "sameStreet"
       from app.deals o, app.deals d where d.id = $1 and o.id <> d.id order by o.received_on desc, o.id`, [dealId])).rows;
    const words = distinctive(row.name);
    const related = others.flatMap(({ sameStreet, ...o }) => {
      const shared = [...distinctive(o.name)].filter((w) => words.has(w)).length;
      const why = sameStreet ? "Same street" : shared >= 2 || (shared === 1 && words.size === 1) ? "Similar name" : null;
      return why ? [{ ...o, why }] : [];
    });
    return { ...toSummary(row), createdBy: row.createdBy, factValues, checks, questions: [...automatic, ...asked], deadlines, notes, requests, duplicates, related };
  }

  return {
    close: () => db.pool.end(),
    /** Throws unless the database answers. For health checks. */
    ping: async () => { await db.pool.query("select 1"); },

    /** Looks up a signed-in email on the allowlist. Web API only: the agent role cannot read this table. */
    async findPerson(email: string): Promise<Person | null> {
      const { rows } = await db.pool.query<Person>("select email, name, role from app.people where email = $1 and active", [email.trim().toLowerCase()]);
      return rows[0] ?? null;
    },

    async searchDeals(actor: Actor, input: s.SearchInput = {}): Promise<DealSummary[]> {
      const q = parse(s.searchInput, input);
      return db.read(actor, async (tx) => {
        const like = q.text ? `%${q.text.replace(/[\\%_]/g, "\\$&")}%` : null;
        const { rows } = await tx.query<SummaryRow>(
          `${SUMMARY} where ($1::text is null or d.name ilike $1 or d.source ilike $1 or exists (select 1 from app.facts f
              where f.deal_id = d.id and f.field = 'address' and f.status = 'active' and concat_ws(' ', f.street, f.city, f.state, f.raw_text) ilike $1))
             and ($2::text is null or d.stage = $2) and ($3::text is null or d.buy_box_result = $3)
           order by d.received_on desc, d.name, d.id limit $4`, [like, q.stage ?? null, q.buyBox ?? null, q.limit]);
        return rows.map(toSummary);
      });
    },

    getDeal: async (actor: Actor, dealId: string): Promise<DealDetail> => {
      const { id } = parse(s.idInput, { id: dealId });
      return db.read(actor, (tx) => getDealIn(tx, id));
    },

    async getHistory(actor: Actor, input: s.HistoryInput = {}): Promise<HistoryEntry[]> {
      const q = parse(s.historyInput, input);
      return db.read(actor, async (tx) => (await tx.query<HistoryEntry>(
        `select h.id::text, at, change_id as "changeId", deal_id as "dealId", actor_type as "actorType", actor_name as actor, action, field,
           old_value as "oldValue", new_value as "newValue", source, note
         from app.history h where ($1::uuid is null or deal_id = $1) and ($2::bigint is null or h.id < $2) order by h.id desc limit $3`,
        [q.dealId ?? null, q.before ?? null, q.limit])).rows);
    },

    /** Adds a deal in New, or holds it for a person when the address matches one already here. */
    async proposeDeal(actor: Actor, input: s.ProposeDealInput): Promise<ProposeResult> {
      const p = parse(s.proposeDealInput, input);
      const warnings = hiddenTextWarnings(input);
      const facts = p.facts.map((f) => toRow(f, p.source, p.receivedOn, warnings));
      if (facts.filter((f) => f.field === "address").length > 1) throw new PipelineError("INVALID", "Give one address.");
      const address = facts.find((f) => f.field === "address");
      return db.write(actor, async (tx) => {
        warnings.push(...(await duplicateCheckWarnings(tx, address)));
        if (address?.street) {
          // Held until commit, so two people adding the same property at once cannot both succeed.
          await tx.query("select app.lock_property($1)", [address.street]);
          const { rows } = await tx.query<{ id: string | null }>("select app.find_duplicate($1,$2,$3,null) as id", [address.street, address.city, address.state]);
          if (rows[0]?.id) return hold(tx, rows[0].id, p, warnings);
        }
        const { id, buyBox } = await createDeal(tx, p, facts, null);
        return { outcome: "created", dealId: id, buyBox, warnings };
      });
    },

    /** Records new values with their source. Any changed key fact makes pending requests out of date. */
    async updateFacts(actor: Actor, input: s.UpdateFactsInput): Promise<{ deal: DealDetail; warnings: string[] }> {
      const p = parse(s.updateFactsPersonInput, input);
      const warnings = hiddenTextWarnings(input);
      const facts = p.facts.map((f) => toRow(f, p.source, p.sourceDate, warnings));
      return db.write(actor, async (tx) => {
        if (p.seenValues) await assertSeen(tx, p.dealId, p.seenValues);
        const address = facts.find((f) => f.field === "address");
        if (address) warnings.push(...(await duplicateCheckWarnings(tx, address)));
        if (p.confirmSeparate) {
          if (!address) throw new PipelineError("INVALID", "There is no address change to confirm.");
          await tx.query("update app.deals set separate_key = app.property_key($2,$3,$4) where id = $1", [p.dealId, address.street, address.city, address.state]);
        }
        await insertFacts(tx, p.dealId, facts);
        return { deal: await getDealIn(tx, p.dealId), warnings };
      });
    },

    /**
     * Settles a disagreement by keeping one of the figures already on file. The value, basis, source and source date
     * are copied from that figure, so a caller cannot get them wrong. History shows who chose it.
     */
    async keepFact(actor: Actor, input: s.KeepFactInput): Promise<DealDetail> {
      const p = parse(s.keepFactInput, input);
      return db.write(actor, async (tx) => {
        const deal = await tx.query("select 1 from app.deals where id = $1 for no key update", [p.dealId]);
        if (!deal.rowCount) throw new PipelineError("NOT_FOUND", "Deal not found.");
        const { rows } = await tx.query<{ field: FactField; active: boolean; others: number }>(
          `select f.field, f.status = 'active' as active,
             (select count(*)::int from app.facts o where o.deal_id = f.deal_id and o.field = f.field and o.status = 'active' and o.id <> f.id) as others
           from app.facts f where f.id = $2 and f.deal_id = $1`, [p.dealId, p.factId]);
        const fact = rows[0];
        if (!fact) throw new PipelineError("NOT_FOUND", "That figure was not found on this deal.");
        if (p.seenValues[fact.field] === undefined)
          throw new PipelineError("INVALID", `Say which ${FIELD_LABELS[fact.field].toLowerCase()} figures you were choosing between.`);
        await assertSeen(tx, p.dealId, p.seenValues);
        if (!fact.active || !fact.others)
          throw new PipelineError("STALE", `${FIELD_LABELS[fact.field]} no longer has figures that disagree. Check the current value.`);
        await tx.query(
          `insert into app.facts (deal_id, field, value_num, raw_text, basis, source, source_date, relation)
           select deal_id, field, value_num, raw_text, basis, source, source_date, 'replaces' from app.facts where id = $1`, [p.factId]);
        return getDealIn(tx, p.dealId);
      });
    },

    async runBuyBox(actor: Actor, dealId: string): Promise<{ result: BuyBoxResult; checks: BuyBoxCheck[] }> {
      const { id } = parse(s.idInput, { id: dealId });
      return db.write(actor, async (tx) => {
        const { rows } = await tx.query<{ result: BuyBoxResult }>("select app.run_buy_box($1) as result", [id]);
        const checks = (await tx.query<BuyBoxCheck>(
          `select check_key as key, label, rule, result, value_used as "valueUsed", reason, flag from app.buy_box_checks where deal_id = $1 order by "position"`, [id])).rows;
        return { result: rows[0]!.result, checks };
      });
    },

    /** Corrects a deal's name. Cancels waiting requests, because the approver was shown the old name. */
    async renameDeal(actor: Actor, input: s.RenameInput): Promise<DealDetail & Warned> {
      const p = parse(s.renameInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        const { rowCount } = await tx.query("update app.deals set name = $2 where id = $1", [p.dealId, p.name]);
        if (!rowCount) throw new PipelineError("NOT_FOUND", "Deal not found.");
        return getDealIn(tx, p.dealId);
      }));
    },

    /** The agent may move among the first three stages. A person may make any move; a gated one records them as approver. */
    async moveDeal(actor: Actor, input: s.MoveInput): Promise<DealDetail & Warned> {
      const p = parse(s.moveInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        const { rows } = await tx.query<{ stage: Stage; keyVersion: number }>(
          `select stage, key_version as "keyVersion" from app.deals where id = $1 for no key update`, [p.dealId]);
        const deal = rows[0];
        if (!deal) throw new PipelineError("NOT_FOUND", "Deal not found.");
        if (p.expectedStage && p.expectedStage !== deal.stage)
          throw new PipelineError("STALE", `This deal is now in ${deal.stage}. Review it again before moving it.`);
        if (deal.stage === p.to) throw new PipelineError("CONFLICT", `This deal is already in ${p.to}.`);
        if (isGated(p.to) && actor.type === "person") {
          // An open request for the same move is answered by this one rather than left hanging.
          const open = await tx.query<{ id: string }>("select id from app.stage_requests where deal_id = $1 and target_stage = $2 and status = 'pending'", [p.dealId, p.to]);
          const requestId = open.rows[0]?.id ?? (await tx.query<{ id: string }>(
            "insert into app.stage_requests (deal_id, target_stage, reason) values ($1,$2,$3) returning id", [p.dealId, p.to, p.note || "Moved directly."])).rows[0]!.id;
          await tx.query("insert into app.stage_decisions (request_id, decision, note, seen_key_version) values ($1,'approved',$2,$3)",
            [requestId, p.note ?? null, p.expectedKeyVersion ?? deal.keyVersion]);
        }
        await tx.query("update app.deals set stage = $2 where id = $1", [p.dealId, p.to]);
        return getDealIn(tx, p.dealId);
      }));
    },

    /** Asks a person to decide a gated move. Asking again while one is waiting returns the waiting request, unchanged, with `alreadyWaiting`. */
    async requestMove(actor: Actor, input: s.RequestMoveInput): Promise<StageRequest & Warned & { alreadyWaiting: boolean }> {
      const p = parse(s.requestMoveInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        await tx.query("select 1 from app.deals where id = $1 for no key update", [p.dealId]);
        const open = await tx.query<{ id: string }>("select id from app.stage_requests where deal_id = $1 and target_stage = $2 and status = 'pending'", [p.dealId, p.target]);
        let id = open.rows[0]?.id;
        const alreadyWaiting = id !== undefined;
        if (!id) {
          const { rows } = await tx.query<{ id: string }>(
            `insert into app.stage_requests (deal_id, target_stage, reason, replaces_request_id)
             values ($1,$2,$3,(select id from app.stage_requests where deal_id = $1 and target_stage = $2 and status in ('stale','superseded') order by requested_at desc limit 1)) returning id`,
            [p.dealId, p.target, p.reason]);
          id = rows[0]!.id;
        }
        return { ...(await tx.query<StageRequest>(`${REQUEST} where r.id = $1`, [id])).rows[0]!, alreadyWaiting };
      }));
    },

    async listRequests(actor: Actor, filter: { mine?: boolean; status?: StageRequest["status"] } = {}): Promise<StageRequest[]> {
      return db.read(actor, async (tx) => (await tx.query<StageRequest>(
        `${REQUEST} where (not $1::boolean or (r.requested_by_type, coalesce(r.requested_by_email, '')) =
             (select a.actor_type, coalesce(a.actor_email, '') from app.current_actor() a))
           and ($2::text is null or r.status = $2) order by r.requested_at desc, r.id limit 200`, [filter.mine ?? false, filter.status ?? null])).rows);
    },

    /** Approves or declines. Approval and stage change are saved together or not at all. People only. */
    async decideRequest(actor: Actor, input: s.DecideInput): Promise<StageRequest & Warned> {
      const p = parse(s.decideInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        const { rows } = await tx.query<{ deal_id: string; target_stage: string }>(
          "insert into app.stage_decisions (request_id, decision, note, seen_key_version) values ($1,$2,$3,$4) returning deal_id, target_stage",
          [p.requestId, p.decision, p.note ?? null, p.seenKeyVersion]);
        if (p.decision === "approved") await tx.query("update app.deals set stage = $2 where id = $1", [rows[0]!.deal_id, rows[0]!.target_stage]);
        return (await tx.query<StageRequest>(`${REQUEST} where r.id = $1`, [p.requestId])).rows[0]!;
      }));
    },

    listDuplicates: (actor: Actor, status: DuplicateHold["status"] = "pending"): Promise<DuplicateHold[]> =>
      db.read(actor, (tx) => holds(tx, "h.status = $1", [status])),
    async getDuplicate(actor: Actor, holdId: string): Promise<DuplicateHold> {
      const { id } = parse(s.idInput, { id: holdId });
      const found = (await db.read(actor, (tx) => holds(tx, "h.id = $1", [id])))[0];
      if (!found) throw new PipelineError("NOT_FOUND", "Possible duplicate not found.");
      return found;
    },

    /** Settles a possible duplicate. People only. Returns the deal it ended up in. */
    async settleDuplicate(actor: Actor, input: s.SettleHoldInput): Promise<{ dealId: string } & Warned> {
      const p = parse(s.settleHoldInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        const { rows } = await tx.query<{ matched: string; proposal: unknown }>(
          "update app.duplicate_holds set status = $2, note = $3 where id = $1 returning matched_deal_id as matched, proposal", [p.holdId, p.outcome, p.note ?? null]);
        const held = rows[0];
        if (!held) throw new PipelineError("NOT_FOUND", "Possible duplicate not found.");
        if (p.outcome === "kept_existing") return { dealId: held.matched };
        const proposal = parse(s.proposeDealInput, held.proposal);
        const facts = proposal.facts.map((f) => toRow(f, proposal.source, proposal.receivedOn, []));
        if (p.outcome === "separate") {
          const a = facts.find((f) => f.field === "address");
          await tx.query("select app.lock_property($1)", [a?.street ?? null]);
          const key = (await tx.query<{ key: string | null }>("select app.property_key($1,$2,$3) as key", [a?.street, a?.city, a?.state])).rows[0]!.key;
          return { dealId: (await createDeal(tx, proposal, facts, key)).id };
        }
        const accepted = facts.filter((f) => p.acceptFields.includes(f.field));
        if (!accepted.length) throw new PipelineError("INVALID", "The listing has no value for that fact.");
        const version = (await tx.query<{ v: number }>("select key_version as v from app.deals where id = $1 for no key update", [held.matched])).rows[0]!.v;
        if (p.seenKeyVersion !== undefined && p.seenKeyVersion !== version)
          throw new PipelineError("STALE", "The deal changed after you opened it. Compare the two again before deciding.");
        await insertFacts(tx, held.matched, accepted);
        if (proposal.notes) await tx.query("insert into app.notes (deal_id, body, source) values ($1,$2,$3)", [held.matched, proposal.notes, proposal.source]);
        for (const d of proposal.deadlines) await tx.query("insert into app.deadlines (deal_id, label, due_on, source) values ($1,$2,$3,$4)", [held.matched, d.label, d.dueOn, proposal.source]);
        return { dealId: held.matched };
      }));
    },

    async addNote(actor: Actor, input: s.NoteInput): Promise<{ id: string } & Warned> {
      const p = parse(s.noteInput, input);
      return withWarnings(input, db.write(actor, async (tx) => (await tx.query<{ id: string }>(
        "insert into app.notes (deal_id, body, source) values ($1,$2,$3) returning id", [p.dealId, p.body, p.source ?? null])).rows[0]!));
    },
    async addQuestion(actor: Actor, input: s.QuestionInput): Promise<{ id: string } & Warned> {
      const p = parse(s.questionInput, input);
      return withWarnings(input, db.write(actor, async (tx) => (await tx.query<{ id: string }>(
        "insert into app.open_questions (deal_id, question) values ($1,$2) returning id", [p.dealId, p.question])).rows[0]!));
    },
    async answerQuestion(actor: Actor, input: s.AnswerInput): Promise<Warned> {
      const p = parse(s.answerInput, input);
      return withWarnings(input, db.write(actor, async (tx) => {
        const { rowCount } = await tx.query("update app.open_questions set status = 'answered', answer = $2 where id = $1", [p.questionId, p.answer]);
        if (!rowCount) throw new PipelineError("NOT_FOUND", "Question not found.");
      }));
    },
    async addDeadline(actor: Actor, input: s.DeadlineInput): Promise<{ id: string } & Warned> {
      const p = parse(s.deadlineInput, input);
      return withWarnings(input, db.write(actor, async (tx) => (await tx.query<{ id: string }>(
        "insert into app.deadlines (deal_id, label, due_on, source) values ($1,$2,$3,$4) returning id", [p.dealId, p.label, p.dueOn, p.source])).rows[0]!));
    },
    async finishDeadline(actor: Actor, deadlineId: string): Promise<void> {
      const { id } = parse(s.idInput, { id: deadlineId });
      return db.write(actor, async (tx) => {
        const { rowCount } = await tx.query("update app.deadlines set status = 'done' where id = $1", [id]);
        if (!rowCount) throw new PipelineError("NOT_FOUND", "Deadline not found.");
      });
    },

    mondaySummary(actor: Actor): Promise<MondaySummary> {
      return db.read(actor, async (tx) => {
        const asOf = (await tx.query<{ d: string }>("select app.today() as d")).rows[0]!.d;
        const deals = (await tx.query<SummaryRow>(`${SUMMARY} order by d.stage_entered_at, d.name, d.id`)).rows.map(toSummary);
        const daysSince = (date: string) => Math.round((Date.parse(asOf) - Date.parse(date)) / 86_400_000);
        const requests = (await tx.query<StageRequest>(`${REQUEST} where r.status = 'pending' or (r.status in ('stale','superseded') and not exists (
            select 1 from app.stage_requests n where n.deal_id = r.deal_id and n.target_stage = r.target_stage and n.requested_at > r.requested_at)
            and d.stage <> r.target_stage and (d.stage = r.from_stage or not (app.is_gated(d.stage) or app.is_gated(r.from_stage)))) order by r.requested_at, r.id`)).rows;
        const deadlines = (await tx.query<Deadline & { dealName: string; daysAway: number }>(
          `select x.id, x.deal_id as "dealId", x.label, x.due_on as "dueOn", x.source, x.status, d.name as "dealName", (x.due_on - app.today())::int as "daysAway"
           from app.deadlines x join app.deals d on d.id = x.deal_id where x.status = 'open' and d.stage not in ('Closed','Passed') order by x.due_on, d.name, x.id`)).rows;
        const counts = (await tx.query<{ stage: Stage; deals: number }>("select stage, count(*)::int as deals from app.deals group by stage")).rows;
        const newest = [...deals].sort((a, b) => b.receivedOn.localeCompare(a.receivedOn));
        return {
          asOf,
          decisions: { requests: requests.filter((r) => r.status === "pending"), duplicates: await holds(tx, "h.status = 'pending'", []) },
          staleRequests: requests.filter((r) => r.status !== "pending"),
          stuck: deals.filter((d) => d.stuck),
          newDeals: newest.filter((d) => daysSince(d.receivedOn) <= NEW_DAYS),
          latestArrival: newest[0] ? { id: newest[0].id, name: newest[0].name, receivedOn: newest[0].receivedOn } : null,
          deadlines,
          counts,
        };
      });
    },
  };
}
export type Pipeline = ReturnType<typeof createPipeline>;
