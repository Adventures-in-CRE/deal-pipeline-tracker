import { FACT_FIELDS, FIELD_LABELS, type FactField } from "@deal-pipeline/core/values";
import { CheckCircle, WarningCircle } from "@phosphor-icons/react";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { send, useAction, useResource, type Deal, type Hold, type Resource } from "../api.ts";
import { lower, shortDate, when } from "../format.ts";
import { activeFacts, listingSummary } from "../logic.ts";
import { BasisChip, Bones, Button, Field, Head, Load, Problem } from "../ui.tsx";
import { NextItem } from "./Review.tsx";

const SETTLED = { merged: "Same property, values updated", kept_existing: "Same property, no changes", separate: "Different property, added as a deal", pending: "" };
const and = (items: string[]) => new Intl.ListFormat("en-US").format(items);

export function DuplicatePage({ id }: { id: string }) {
  const from = useResource<Hold>(`/api/duplicates/${encodeURIComponent(id)}`);
  return <Load from={from} skeleton={<Bones rows={8} />}>{(hold) => <WithDeal hold={hold} from={from} />}</Load>;
}
/** Nothing is compared until the existing deal has loaded, so a figure still on its way never reads as missing. */
function WithDeal({ hold, from }: { hold: Hold; from: Resource<Hold> }) {
  const deal = useResource<Deal>(`/api/deals/${hold.matchedDealId}`);
  // One notice is enough when both are out of date.
  return <Load from={deal.data && from.error ? { ...deal, error: undefined } : deal} skeleton={<Bones rows={8} />}>{(d) => <Compare hold={hold} deal={d} refresh={async () => { await Promise.all([from.refresh(), deal.refresh()]); }} />}</Load>;
}

type Pick = "recorded" | "listing";
function Compare({ hold, deal, refresh }: { hold: Hold; deal: Deal; refresh: () => Promise<void> }) {
  const differing = FACT_FIELDS.filter((f) => f !== "address" && hold.facts.some((x) => x.field === f && x.differs));
  // Nothing is chosen for the person: every differing value needs a decision.
  const [picks, setPicks] = useState<Partial<Record<FactField, Pick>>>({});
  const [note, setNote] = useState("");
  const [result, setResult] = useState<string>();
  const opened = useRef(hold.matchedKeyVersion);
  const moved = hold.matchedKeyVersion !== opened.current;
  const settle = useAction(async (same: boolean) => {
    const acceptFields = differing.filter((f) => picks[f] === "listing");
    const outcome = !same ? "separate" : acceptFields.length ? "merged" : "kept_existing";
    try {
      const { dealId } = await send<{ dealId: string }>(`/api/duplicates/${hold.id}/settle`, { outcome, note: note || null, ...(outcome === "merged" ? { acceptFields, seenKeyVersion: opened.current } : {}) });
      setResult(dealId);
    } finally {
      await refresh();
      requestAnimationFrame(() => { if (!document.querySelector(".settle")) { window.scrollTo(0, 0); document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true }); } });
    }
  });
  const pending = hold.status === "pending";
  const recorded = (f: FactField) => activeFacts(deal, f);
  const listed = (f: FactField) => hold.facts.filter((x) => x.field === f);
  const matching = FACT_FIELDS.filter((f) => !differing.includes(f) && listed(f).length > 0);
  const unmentioned = FACT_FIELDS.filter((f) => listed(f).length === 0 && recorded(f).length > 0);
  const todo = differing.filter((f) => !picks[f]).map((f) => lower(FIELD_LABELS[f])), update = differing.filter((f) => picks[f] === "listing").map((f) => FIELD_LABELS[f]);
  // A source is repeated only when it is not the one already named at the top of the column.
  const from = (v: { source: string; sourceDate: string }, source: string | undefined, date: string | null | undefined) => (v.source === source && v.sourceDate === date ? null : <small><bdi>{v.source}</bdi>, {shortDate(v.sourceDate)}</small>);
  const left = (f: FactField) => recorded(f).length ? recorded(f).map((v) => <span key={v.id} className="held">{v.shown}{v.basis === "unstated" && <BasisChip />}{from(v, deal.source, deal.receivedOn)}</span>) : <span className="held"><span className="warn">Missing</span></span>;
  const right = (f: FactField) => listed(f).map((v, i) => <span key={i} className="held">{v.shown}{v.basis === "unstated" && <BasisChip />}{from(v, hold.source, hold.receivedOn)}</span>);
  const option = (f: FactField, pick: Pick, value: ReactNode) => pending && hold.readable
    ? <label className="pick"><input type="radio" name={f} checked={picks[f] === pick} onChange={() => setPicks((p) => ({ ...p, [f]: pick }))} /><span className="sr">{FIELD_LABELS[f]}, {pick === "recorded" ? "existing deal" : "new listing"}:</span><span>{value}</span></label> : value;
  const head = (
    <thead><tr><th><span className="sr">Fact</span></th>
      <th scope="col"><Link href={`/deals/${hold.matchedDealId}`}>{hold.matchedDealName}</Link><small>Existing deal</small><small><bdi>{deal.source}</bdi>, {shortDate(deal.receivedOn)}</small></th>
      <th scope="col">{hold.name}<small>New listing</small><small><bdi>{hold.source}</bdi>{hold.receivedOn && `, ${shortDate(hold.receivedOn)}`}</small></th></tr></thead>
  );
  return (
    <div className="page">
      <Head crumb={{ href: "/", name: "Deal Status" }} title="Duplicate Review" sub={<p className="soft">{deal.facts.address ?? hold.facts.find((f) => f.field === "address")?.current}</p>} />
      <div className="stack narrow">
        {!pending && <div className="notice good" role="status"><CheckCircle weight="fill" aria-hidden /><p><strong>{SETTLED[hold.status]}</strong> {hold.decidedBy}{hold.decidedAt ? `, ${when(hold.decidedAt)}` : ""}{hold.note && <>. Note: <bdi>{hold.note}</bdi></>}</p><span className="row"><Link className="button secondary small" href={`/deals/${result ?? hold.matchedDealId}`}>Open Deal</Link><NextItem /></span></div>}
        {!hold.readable && <div className="notice bad" role="alert"><WarningCircle weight="fill" aria-hidden /><p>Unreadable listing. Dismiss only.</p></div>}
        {pending && moved && <div className="notice warn" role="alert"><WarningCircle weight="fill" aria-hidden /><p><bdi>{hold.matchedDealName}</bdi> changed. New values shown.</p><Button small onClick={() => { opened.current = hold.matchedKeyVersion; setPicks({}); }}>Use New Values</Button></div>}
        <section className="card" aria-labelledby="conflicts"><h2 id="conflicts">Conflicting Values</h2>
          <table className="data compare"><colgroup><col className="name" /><col /><col /></colgroup>{head}<tbody>
            {differing.length === 0 && <tr><td colSpan={3} className="soft">{listingSummary(hold).text}</td></tr>}
            {differing.map((f) => <tr key={f}><th scope="row">{FIELD_LABELS[f]}</th><td>{option(f, "recorded", left(f))}</td><td>{option(f, "listing", right(f))}</td></tr>)}
          </tbody></table>
          {pending && (
            <div className="settle pad">
              <Field label="Note"><textarea rows={2} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              <Problem error={settle.error} />
              {hold.readable && todo.length > 0 && <p id="todo" className="soft">Select {and(todo)}</p>}
              <div className="row">
                {hold.readable
                  ? <><Button kind={todo.length ? "secondary" : "primary"} busy={settle.busy} disabled={todo.length > 0 || moved} aria-describedby={todo.length ? "todo" : undefined} onClick={() => void settle.run(true)}>{todo.length ? "Same Property" : update.length ? `Same Property: Update ${and(update)}` : "Same Property: No Changes"}</Button>
                    <Button disabled={settle.busy} onClick={() => void settle.run(false)}>Different Property</Button></>
                  : <Button busy={settle.busy} onClick={() => void settle.run(true)}>Dismiss</Button>}
              </div>
            </div>
          )}
        </section>
        {matching.length > 0 && <section className="card" aria-labelledby="matches"><h2 id="matches">Matching Values</h2>
          <table className="data compare"><colgroup><col className="name" /><col /><col /></colgroup><thead className="sr"><tr><th>Fact</th><th>Existing deal</th><th>New listing</th></tr></thead><tbody>
            {matching.map((f) => <tr key={f}><th scope="row">{FIELD_LABELS[f]}</th><td>{left(f)}</td><td>{right(f)}</td></tr>)}
          </tbody></table></section>}
        {hold.readable && unmentioned.length > 0 && <section className="card" aria-labelledby="unmentioned"><h2 id="unmentioned">Existing Deal Only</h2>
          <table className="data compare"><colgroup><col className="name" /><col /><col /></colgroup><thead className="sr"><tr><th>Fact</th><th>Existing deal</th><th>New listing</th></tr></thead><tbody>
            {unmentioned.map((f) => <tr key={f}><th scope="row">{FIELD_LABELS[f]}</th><td>{left(f)}</td><td className="soft">Not given</td></tr>)}
          </tbody></table></section>}
        <section className="card" aria-labelledby="notes"><h2 id="notes">Deal Notes</h2>
          <table className="data compare"><colgroup><col className="name" /><col /><col /></colgroup><thead className="sr"><tr><th>Record</th><th>Existing deal</th><th>New listing</th></tr></thead><tbody>
            <tr><th scope="row">Notes</th><td className="body">{deal.notes.map((n) => n.body).join("\n") || <span className="soft">None</span>}</td><td className="body">{hold.notes ?? <span className="soft">None</span>}</td></tr></tbody></table></section>
      </div>
    </div>
  );
}
