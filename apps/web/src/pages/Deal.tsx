import { STAGES, type FactField, type Stage } from "@deal-pipeline/core/values";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "wouter";
import { keepFigure, read, send, sendDecision, useAction, useResource, type Deal, type Fact, type HistoryEntry } from "../api.ts";
import { count, daysAway, daysUntil, describe, fullDate, shortDate, sourceText, when } from "../format.ts";
import { activeFacts, checkOf, historyRows, isGated, itemText, listingSummary, nextStep, openItems, type OpenItem } from "../logic.ts";
import { Actor, BasisChip, Bones, Button, BuyBox, Chip, currentSources, Field, Head, Load, Metrics, NoteItem, Problem, refocus, Result, Side, StageTrack } from "../ui.tsx";
import { ExpiryNote, FactForm } from "./FactForm.tsx";
import { Flags, NewNotes } from "./Review.tsx";

type Changed = () => Promise<void>;
const isStage = (s: string | null): s is Stage => (STAGES as readonly string[]).includes(s ?? "");

function MoveForm({ deal, first, changed, close }: { deal: Deal; first: Stage | ""; changed: Changed; close: () => void }) {
  const [to, setTo] = useState<Stage | "">(first === deal.stage ? "" : first);
  const [note, setNote] = useState("");
  const gated = isGated(to), pass = to === "Passed";
  const waiting = deal.requests.find((r) => r.status === "pending");
  const move = useAction(async () => {
    const path = `/api/deals/${deal.id}/move`, body = { to, note: note || null, expectedStage: deal.stage, expectedKeyVersion: deal.keyVersion };
    await (gated ? sendDecision(deal, changed, path, body) : send(path, body));
    await changed();
    close();
  });
  // Notes already on the deal page when this form opened are not new.
  const [before] = useState(() => new Set(deal.notes.map((n) => n.id)));
  const me = useResource<{ name: string }>("/api/me").data?.name;
  return (
    <form className="card move" aria-labelledby="move" onSubmit={(e) => { e.preventDefault(); void move.run(); }}>
      <h2 id="move">{pass ? "Pass on Deal" : "Change Stage"}</h2>
      <div className="pad">
        <div className="fields">
          <Field label="Stage"><select autoFocus required value={to} onChange={(e) => setTo(e.target.value as Stage)}><option value="" disabled>Select</option>{STAGES.filter((s) => s !== deal.stage).map((s) => <option key={s}>{s}</option>)}</select></Field>
          {gated && <Field label="Note"><input maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
        </div>
        {gated && <div><h3>Open Items</h3><Flags deal={deal} /><p className="approver">Approver: <strong>{me ?? "You"}</strong>. Price: <strong>{deal.facts.price ?? "missing"}</strong>. Cap rate: <strong>{deal.facts.cap_rate ?? "missing"}</strong></p><NewNotes title="New Notes" notes={deal.notes.filter((n) => !before.has(n.id))} error={move.error} /></div>}
        {waiting && to && waiting.target !== to && <p className="soft">Cancels the pending {waiting.target === "Passed" ? "pass" : waiting.target} request.</p>}
        <Problem error={move.error?.code === "NEW_NOTE" ? undefined : move.error}>{move.error?.code === "STALE" && <Button small onClick={() => void changed()}>Show Latest</Button>}</Problem>
        <div className="row"><Button kind="primary" type="submit" busy={move.busy} disabled={!to || move.paused}>{pass ? "Pass on Deal" : gated ? `Approve ${to}` : "Change Stage"}</Button><Button onClick={close}>Cancel</Button></div>
      </div>
    </form>
  );
}

function RenameForm({ deal, changed, close }: { deal: Deal; changed: Changed; close: () => void }) {
  const [name, setName] = useState(deal.name);
  const save = useAction(async () => { await send(`/api/deals/${deal.id}/name`, { name }); await changed(); close(); });
  return (
    <form className="card move" aria-labelledby="rename-title" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
      <h2 id="rename-title">Rename Deal</h2>
      <div className="pad">
        <Field label="Deal name"><input autoFocus required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {deal.pendingRequests > 0 && <p className="soft">Cancels the pending approval request.</p>}
        <Problem error={save.error} />
        <div className="row"><Button kind="primary" type="submit" busy={save.busy} disabled={name.trim() === deal.name}>Save</Button><Button onClick={close}>Cancel</Button></div>
      </div>
    </form>
  );
}

/** A small form that opens in place and sends one thing. */
function Adder({ id, label, name, path, body, changed, small, children }: { id: string; label: string; name: string; path: string; body: (f: FormData) => unknown; changed: Changed; small?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = () => { setOpen(false); refocus(id); };
  const save = useAction(async (form: FormData) => { await send(path, body(form)); await changed(); close(); });
  if (!open) return <Button id={id} kind={small ? "secondary" : "quiet"} small={small} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <form className="form" aria-label={name} onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void save.run(new FormData(e.currentTarget)); }}>
      {children}<Problem error={save.error} />
      <div className="row"><Button kind="primary" type="submit" busy={save.busy}>Save</Button><Button onClick={close}>Cancel</Button></div>
    </form>
  );
}

/** Two sources disagree: one click keeps the right figure, with that figure's own source and date. */
function Conflict({ deal, item, changed }: { deal: Deal; item: Extract<OpenItem, { kind: "conflict" }>; changed: Changed }) {
  const pick = useAction(async (f: Fact) => {
    try { await keepFigure(deal, f); } finally { await changed(); }
  });
  return (
    <li><p><Chip tone="warn">{item.name} conflict</Chip></p>
      <div className="choices">{item.values.toReversed().map((f) => <Button key={f.id} disabled={pick.busy} onClick={() => void pick.run(f)}><span className="sr">Use </span><strong>{f.shown}</strong><small><bdi>{f.source}</bdi>, {shortDate(f.sourceDate)}</small></Button>)}</div>
      <ExpiryNote deal={deal} /><Problem error={pick.error} /></li>
  );
}

function OpenItems({ deal, changed, edit }: { deal: Deal; changed: Changed; edit: (f: FactField) => void }) {
  const [basis, setBasis] = useState(false);
  const closeBasis = () => { setBasis(false); refocus("set-basis"); };
  const items = openItems(deal), rate = activeFacts(deal, "cap_rate");
  const asked = deal.questions.filter((q) => q.id !== null && q.status === "open"), answered = deal.questions.filter((q) => q.status === "answered");
  const requests = deal.requests.filter((r) => r.status === "pending"), held = deal.duplicates.filter((d) => d.status === "pending");
  const none = items.length + asked.length + requests.length + held.length === 0;
  return (
    <section className="card items" aria-labelledby="items">
      <h2 id="items">Open Items</h2>
      <ul>
        {none && <li className="soft"><p>None{deal.buyBox === "pass" && nextStep(deal.stage) ? `. ${nextStep(deal.stage)}` : ""}</p></li>}
        {requests.map((r) => <li key={r.id}><p><Chip>Approval</Chip> {r.target === "Passed" ? "Pass" : r.target} request</p><Link className="button primary small" href={`/deals/${deal.id}/requests/${r.id}`}>Review</Link></li>)}
        {held.map((h) => <li key={h.id}><p><Chip>Possible duplicate</Chip> <span><bdi>{h.name}</bdi> <small className="inline">{listingSummary(h).text}</small></span></p><Link className="button primary small" href={`/duplicates/${h.id}`} aria-label={`Compare ${h.name}`}>Compare</Link></li>)}
        {items.map((i) => i.kind === "conflict" ? <Conflict key={i.field} deal={deal} item={i} changed={changed} />
          : i.kind === "basis" ? (
            <li key="basis"><p><BasisChip /> Cap rate {i.shown}</p>
              {basis && rate.length === 1 ? <FactForm deal={deal} field="cap_rate" confirm={rate[0]!} refresh={changed} onCancel={closeBasis} onDone={() => { setBasis(false); void changed(); }} />
                : rate.length === 1 && <Button small id="set-basis" onClick={() => setBasis(true)}>Set Basis</Button>}</li>
          ) : i.kind === "raised" ? (
            <li key={i.question}><p><Chip tone="warn">Address</Chip> <span>{i.question}</span></p><Button small onClick={() => edit("address")}>Update Address</Button></li>
          ) : <li key={`${i.kind}-${i.field}`}><p><Chip tone="warn">{i.kind === "words" ? `${i.name} not stated` : i.kind === "pro_forma" ? `${i.name} is pro forma` : itemText(i)}</Chip> {i.kind === "words" || i.kind === "pro_forma" ? i.shown : ""}</p>
              <Button small onClick={() => edit(i.field)}>{i.kind === "words" || i.kind === "missing" ? "Add" : "Update"} {i.name.replace(/\b[a-z]/g, (c) => c.toUpperCase())}</Button></li>)}
        {asked.map((q) => <li key={q.id}><p><Chip tone="warn">Question</Chip> <span>{q.question} <small className="inline">{q.askedBy}</small></span></p>
          <Adder id={`answer-${q.id}`} small label="Answer" name="Answer" path={`/api/questions/${q.id}/answer`} changed={changed} body={(f) => ({ answer: f.get("answer") })}><Field label="Answer"><textarea name="answer" required rows={2} autoFocus /></Field></Adder></li>)}
        {answered.length > 0 && <li><details><summary>{count(answered.length, "answered question")}</summary>{answered.map((q) => <p key={q.id}>{q.question}<small>{q.answer} ({q.answeredBy})</small></p>)}</details></li>}
        <li><Adder id="add-question" label="Add Question" name="New question" path={`/api/deals/${deal.id}/questions`} changed={changed} body={(f) => ({ question: f.get("question") })}><Field label="Question"><textarea name="question" required maxLength={1000} rows={2} autoFocus /></Field></Adder></li>
      </ul>
    </section>
  );
}

function Deadlines({ deal, changed }: { deal: Deal; changed: Changed }) {
  const done = useAction(async (id: string) => { await send(`/api/deadlines/${id}/done`); await changed(); });
  return (
    <Side id="deadlines" title="Upcoming Deadlines">
      <ul className="list">
        {deal.deadlines.map((d) => { const away = daysUntil(d.dueOn); return (
          <li key={d.id}><span>{d.label}<small>{d.source}</small></span>
            <span>{fullDate(d.dueOn)}<small className={d.status === "open" && away < 0 ? "bad" : ""}>{d.status === "done" ? "Done" : daysAway(away)}</small>
              {d.status === "open" && <Button kind="quiet" busy={done.busy} onClick={() => void done.run(d.id)} aria-label={`Mark Done: ${d.label}`}>Mark Done</Button>}</span></li>
        ); })}
        <li><Adder id="add-deadline" label="Add Deadline" name="New deadline" path={`/api/deals/${deal.id}/deadlines`} changed={changed} body={(f) => ({ label: f.get("label"), dueOn: f.get("dueOn"), source: f.get("source") })}>
          <Field label="Deadline"><input name="label" required maxLength={200} autoFocus placeholder="Offers due" /></Field>
          <Field label="Date"><input name="dueOn" type="date" required /></Field>
          <Field label="Source"><input name="source" required maxLength={300} placeholder="Broker email" /></Field>
        </Adder></li>
      </ul>
      <Problem error={done.error} />
    </Side>
  );
}
function Notes({ deal, changed }: { deal: Deal; changed: Changed }) {
  return (
    <Side id="notes" title="Deal Notes"><ul className="list">
      {deal.notes.map((n) => <NoteItem key={n.id} n={n} />)}
      <li><Adder id="add-note" label="Add Note" name="New note" path={`/api/deals/${deal.id}/notes`} changed={changed} body={(f) => ({ body: f.get("body") })}><Field label="Note"><textarea name="body" required maxLength={10000} rows={3} autoFocus /></Field></Adder></li>
    </ul></Side>
  );
}

const STATUS = { pending: "Pending", stale: "Expired", approved: "Approved", declined: "Declined", superseded: "Cancelled" } as const;
const Requests = ({ deal }: { deal: Deal }) => deal.requests.length === 0 ? null : (
  <Side id="requests" title="Approval Requests"><ul className="list">{deal.requests.map((r) => (
    <li key={r.id}><span><Link href={`/deals/${deal.id}/requests/${r.id}`}>{r.target === "Passed" ? "Pass" : r.target}</Link><small>{r.requestedBy === r.decidedBy ? "Direct move" : r.requestedBy}, {when(r.requestedAt)}</small>
      {r.decidedBy && r.decidedAt && <small>{r.decidedBy}, {when(r.decidedAt)}</small>}{r.statusReason && <small>{r.statusReason}</small>}</span><span><Chip>{STATUS[r.status]}</Chip></span></li>
  ))}</ul></Side>
);

function Entry({ h }: { h: HistoryEntry }) {
  return <>{describe(h)}{h.note && <small>{h.note}</small>}{h.source && <small>{sourceText(h.source)}</small>}</>;
}
function History({ deal }: { deal: Deal }) {
  const first = useResource<HistoryEntry[]>(`/api/deals/${deal.id}/history?v=${deal.keyVersion}-${deal.stage}-${deal.notes.length}-${deal.requests.length}-${deal.questions.filter((q) => q.id).map((q) => q.status).join("")}-${deal.deadlines.map((d) => d.status).join("")}-${deal.duplicates.length}`);
  const [older, setOlder] = useState<HistoryEntry[]>([]);
  const [end, setEnd] = useState(false);
  const all = [...(first.data ?? []), ...older.filter((o) => !first.data?.some((f) => f.id === o.id))];
  const more = useAction(async () => {
    const next = await read<HistoryEntry[]>(`/api/deals/${deal.id}/history?before=${all.at(-1)!.id}`);
    setOlder((o) => [...o, ...next]);
    setEnd(next.length < 50);
  });
  return (
    <section className="card" aria-labelledby="history"><h2 id="history">Deal History</h2>
      {first.data === undefined ? (first.error ? <Problem error={first.error}><Button small onClick={() => void first.refresh()}>Try Again</Button></Problem> : <p className="soft pad" role="status">Loading</p>) : (
        <table className="data history"><thead><tr><th>Date</th><th>User</th><th>Change</th></tr></thead><tbody>
          {historyRows(all).map((row) => { const h = row[0]!; return (
            <tr key={h.id}><td><time dateTime={h.at}>{when(h.at)}</time></td><td><Actor type={h.actorType}>{h.actor}</Actor></td>
              <td>{row.length > 3 ? <details><summary>{h.actorType === "system" ? "Data import" : row.some((x) => x.action === "deal_created") ? "Deal added" : "Changes"} ({row.length})</summary><ul>{row.map((x) => <li key={x.id}><Entry h={x} /></li>)}</ul></details>
                : <ul>{row.map((x) => <li key={x.id}><Entry h={x} /></li>)}</ul>}</td></tr>
          ); })}
        </tbody></table>
      )}
      <Problem error={more.error} />
      {!end && (first.data?.length ?? 0) >= 50 && <div className="pad"><Button busy={more.busy} onClick={() => void more.run()}>Show Earlier</Button></div>}
    </section>
  );
}

export function DealPage({ id }: { id: string }) {
  const from = useResource<Deal>(`/api/deals/${encodeURIComponent(id)}`);
  const [params, setParams] = useSearchParams();
  const asked = params.get("move");
  const [open, setOpen] = useState<"move" | "rename" | undefined>(isStage(asked) ? "move" : undefined);
  const [editing, setEditing] = useState<FactField>();
  const close = (button: string) => () => { setOpen(undefined); if (asked) setParams({}, { replace: true }); refocus(button); };
  return (
    <Load from={from} skeleton={<Bones rows={10} />}>
      {(deal) => {
        const stopEdit = () => { const f = editing; setEditing(undefined); if (f) refocus(`edit-${f}`); };
        return (
          <div className="page">
            <Head crumb={{ href: "/pipeline", name: "Pipeline" }} title={deal.name} sub={<>
              <p className="soft">{deal.facts.address ?? "Address missing"}</p>
              <p className="soft">Received {fullDate(deal.receivedOn)}, <bdi>{deal.source}</bdi></p>
              <p className="chips"><Result value={deal.buyBox} /><Chip>{count(deal.daysInStage, "day")} in {deal.stage}</Chip>{deal.stuck && <Chip>Stuck</Chip>}</p></>}>
              {!open && <><Button id="rename" onClick={() => setOpen("rename")}>Rename</Button><Button id="change-stage" onClick={() => setOpen("move")}>Change Stage</Button></>}
            </Head>
            {open === "move" && <MoveForm deal={deal} first={isStage(asked) ? asked : ""} changed={from.refresh} close={close("change-stage")} />}
            {open === "rename" && <RenameForm deal={deal} changed={from.refresh} close={close("rename")} />}
            <StageTrack stage={deal.stage} />
            <Metrics items={([["Price", "price", "price"], ["Cap Rate", "cap_rate", "cap_rate"], ["Size (SF)", "size_sf", "size"], ["Leased", "leased", "leased"]] as const).map(([name, f, key]) => ({ name, shown: deal.facts[f], check: checkOf(deal.checks, key) }))} />
            <div className="duo">
              <div className="stack">
                <OpenItems deal={deal} changed={from.refresh} edit={setEditing} />
                <BuyBox checks={deal.checks} sources={currentSources(deal)} edit={{
                  open: editing, start: setEditing, earlier: (f) => deal.factValues.filter((v) => v.field === f && !v.active),
                  form: editing && <FactForm key={editing} deal={deal} field={editing} refresh={from.refresh} onCancel={stopEdit} onDone={() => { stopEdit(); void from.refresh(); }} />,
                }} />
                <History deal={deal} />
              </div>
              <div className="stack">
                <Requests deal={deal} />
                <Deadlines deal={deal} changed={from.refresh} />
                <Notes deal={deal} changed={from.refresh} />
                {deal.related.length > 0 && <Side id="related" title="Related Deals"><ul className="list">{deal.related.map((r) => <li key={r.id}><span><Link href={`/deals/${r.id}`}>{r.name}</Link><small>{r.why}, {r.stage}</small></span></li>)}</ul></Side>}
              </div>
            </div>
          </div>
        );
      }}
    </Load>
  );
}
