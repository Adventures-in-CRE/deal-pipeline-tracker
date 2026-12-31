import { CheckCircle, Question, WarningCircle, XCircle } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { sendDecision, useAction, useResource, type ApiError, type Deal, type Monday } from "../api.ts";
import { when } from "../format.ts";
import { canReverse, checkOf, notesSince, openFlags, requestTrack, sourceAtRequest } from "../logic.ts";
import { Actor, Bones, BuyBox, Button, Field, Head, Load, Metrics, NoteItem, Problem, StageTrack } from "../ui.tsx";

export const Flags = ({ deal }: { deal: Deal }) => {
  const flags = openFlags(deal);
  return flags.length === 0 ? <p className="soft pad">None</p> : <ul className="flags">{flags.map((f) => <li key={f.text} className={f.fails ? "bad" : ""}>{f.fails ? <XCircle weight="fill" aria-hidden /> : <Question weight="fill" aria-hidden />}<span>{f.text}</span></li>)}</ul>;
};
/** The next approval or duplicate still waiting, so a person can work through them. */
export function NextItem() {
  const m = useResource<Monday>("/api/monday").data;
  const r = m?.decisions.requests[0], h = m?.decisions.duplicates[0];
  return r ? <Link className="button primary small" href={`/deals/${r.dealId}/requests/${r.id}`}>Next Item</Link> : h ? <Link className="button primary small" href={`/duplicates/${h.id}`}>Next Item</Link> : <Link className="button secondary small" href="/">Deal Status</Link>;
}

/** Notes the person deciding may not have seen. Nothing at all when there are none. `error` says when one stopped a decision. */
export function NewNotes({ title, notes, error }: { title: string; notes: Deal["notes"]; error?: ApiError | undefined }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that was pressed is disabled for a moment, so the keyboard and the reader's eye move to the note instead.
  useEffect(() => { if (error?.code === "NEW_NOTE") { heading.current?.parentElement?.scrollIntoView({ block: "center" }); heading.current?.focus({ preventScroll: true }); } }, [error]);
  if (notes.length === 0) return null;
  return <section className="since" aria-labelledby="since"><h3 id="since" ref={heading} tabIndex={-1}>{title}</h3>
  {error?.code === "NEW_NOTE" && <div className="notice warn" role="alert"><WarningCircle weight="fill" aria-hidden /><p>{error.message}</p></div>}
  <ul className="list">{notes.map((n) => <NoteItem key={n.id} n={n} />)}</ul></section>;
}

/** The outcome is at the top; the buttons that were pressed are at the side or the bottom. */
function showOutcome() {
  window.scrollTo(0, 0);
  if (!document.querySelector(".decide")) document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
}

export function ReviewPage({ id, requestId }: { id: string; requestId: string }) {
  const from = useResource<Deal>(`/api/deals/${encodeURIComponent(id)}`);
  // The first version shown is the one being decided on. If the deal changes underneath, say so instead of swapping it.
  const opened = useRef<number>(undefined);
  const [note, setNote] = useState("");
  const decide = useAction(async (deal: Deal, decision: "approved" | "declined") => {
    try { await sendDecision(deal, from.refresh, `/api/requests/${requestId}/decision`, { decision, note: note || null, seenKeyVersion: opened.current }); } finally { await from.refresh(); }
    requestAnimationFrame(showOutcome);
  });
  const error = decide.error;
  // A new note brings itself into view (see NewNotes).
  useEffect(() => { if (error && !(error.code === "NEW_NOTE" && document.querySelector(".since"))) showOutcome(); }, [error]);
  return (
    <Load from={from} skeleton={<Bones rows={10} />}>
      {(deal) => {
        const r = deal.requests.find((x) => x.id === requestId);
        if (!r) return <div className="page"><Head title="Request Not Found" /><p><Link className="button secondary" href={`/deals/${id}`}>{deal.name}</Link></p></div>;
        if (opened.current === undefined) opened.current = deal.keyVersion;
        const pass = r.target === "Passed", pending = r.status === "pending";
        const undo = canReverse(r, deal);
        const shown = (f: keyof typeof r.snapshot.keyFacts) => r.snapshot.keyFacts[f]?.map((v) => v.shown).join(" or ");
        const buttons = <><Button kind="primary" type="submit" form="decide" busy={decide.busy} disabled={decide.paused}>{pass ? "Pass on Deal" : `Approve ${r.target}`}</Button><Button disabled={decide.busy || decide.paused} onClick={() => void decide.run(deal, "declined")}>{pass ? `Keep in ${r.fromStage}` : "Decline"}</Button></>;
        return (
          <div className={`page${pending ? " deciding" : ""}`}>
            <Head crumb={{ href: "/", name: "Deal Status" }} title={`${pass ? "Pass" : r.target} Request`} tab={`${pass ? "Pass" : r.target} request, ${deal.name}`} sub={<p className="soft"><Link className="subject" href={`/deals/${deal.id}`}>{deal.name}</Link>{shown("address") ?? "address missing"}</p>} />
            {(r.status === "approved" || r.status === "declined") && (
              <div className={`notice ${r.status === "approved" ? "good" : "plain"}`} role="status">
                {r.status === "approved" ? <CheckCircle weight="fill" aria-hidden /> : <XCircle weight="fill" aria-hidden />}
                <p><strong>{r.status === "approved" ? "Approved" : "Declined"}</strong> {r.decidedBy}{r.decidedAt ? `, ${when(r.decidedAt)}` : ""}. Stage: {deal.stage}{r.statusReason && <>. Note: <bdi>{r.statusReason}</bdi></>}{undo && <><br />To reverse, change the stage to {r.target}.</>}</p>
                {undo && <Link className="button secondary small" href={`/deals/${deal.id}?move=${encodeURIComponent(r.target)}`}>Change Stage</Link>}<NextItem />
              </div>
            )}
            {r.status === "stale" && <div className="notice warn" role="alert"><WarningCircle weight="fill" aria-hidden /><p><strong>Expired. Approval unavailable.</strong> {r.statusReason} Resubmission required: {r.requestedByType === "agent" ? "AI analyst" : r.requestedBy}</p></div>}
            {r.status === "superseded" && <div className="notice warn" role="status"><WarningCircle weight="fill" aria-hidden /><p><strong>Cancelled. Approval unavailable.</strong> {r.statusReason}</p></div>}
            {/* Once the request is settled or expired, the notice above already says so. */}
            {pending && error?.code !== "NEW_NOTE" && <Problem error={error} />}
            <StageTrack {...requestTrack(r, deal)} />
            <Metrics items={([["Price", "price", "price"], ["Cap Rate", "cap_rate", "cap_rate"], ["Size (SF)", "size_sf", "size"], ["Leased", "leased", "leased"]] as const).map(([name, f, key]) => ({ name, shown: shown(f), check: checkOf(r.snapshot.checks, key) }))} />
            <div className={pending ? "duo" : "stack"}>
              <div className="stack">
                <section className="card" aria-labelledby="why"><h2 id="why">{r.requestedByType === "agent" ? "Analyst Comment" : "Request Comment"}</h2><div className="pad"><p className="body">{r.reason}</p><small><Actor type={r.requestedByType}>{r.requestedBy}, {when(r.requestedAt)}</Actor></small></div></section>
                <BuyBox checks={r.snapshot.checks} sources={(f) => (r.snapshot.keyFacts[f] ?? []).flatMap((v) => sourceAtRequest(deal.factValues, f, v.shown, r.requestedAt) ?? [])} />
              </div>
              {pending && (
                <form id="decide" className="card decide" aria-labelledby="open" onSubmit={(e) => { e.preventDefault(); void decide.run(deal, "approved"); }}>
                  <h2 id="open">Open Items</h2><Flags deal={deal} /><NewNotes title="Notes Since Request" notes={notesSince(r, deal)} error={error} />
                  <div className="pad"><Field label={`Note (the ${r.requestedByType === "agent" ? "analyst" : "requester"} sees this)`}><textarea rows={2} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></Field><div className="buttons"><p className="deciding-on"><strong>{deal.name}</strong> {shown("price") ?? "Price missing"}</p>{buttons}</div></div>
                </form>
              )}
            </div>
          </div>
        );
      }}
    </Load>
  );
}
