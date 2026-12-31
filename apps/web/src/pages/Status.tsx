import { STAGES } from "@deal-pipeline/core/values";
import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { send, useAction, useResource, type DealSummary, type Hold, type Monday, type StageRequest } from "../api.ts";
import { daysAway, fullDate, longDate, when } from "../format.ts";
import { listingFigures, listingSummary, nextStep, sections } from "../logic.ts";
import { Bones, Button, Days, Figure, Head, Issues, Line, Load, Problem } from "../ui.tsx";

const place = (d: DealSummary) => d.facts.address?.split(", ").slice(-2).join(", ") ?? "Address missing";

/** One deal in the status table. Any cell can be replaced by what the section needs to say. */
function Row({ deal, name, sub, price, cap, size, leased, issues, action }: { deal: DealSummary; name?: ReactNode; sub?: ReactNode; price?: ReactNode; cap?: ReactNode; size?: ReactNode; leased?: ReactNode; issues?: ReactNode; action?: ReactNode }) {
  return (
    <tr>
      <th scope="row">{name ?? <Link href={`/deals/${deal.id}`}>{deal.name}</Link>}<small>{sub ?? place(deal)}</small></th>
      <td className="stage">{deal.stage}</td>
      <td className="num price">{price ?? <Figure deal={deal} field="price" />}</td>
      <td className="num cap">{cap ?? <Figure deal={deal} field="cap_rate" />}</td>
      <td className="num size">{size ?? <Figure deal={deal} field="size_sf" />}</td>
      <td className="num leased">{leased ?? <Figure deal={deal} field="leased" />}</td>
      <td className="num"><Days deal={deal} /></td>
      <td className="issues">{issues ?? <Issues deal={deal} />}</td>
      <td className="act">{action}</td>
    </tr>
  );
}
const Recorded = ({ word = "Recorded", children }: { word?: string; children: ReactNode }) => <small className="recorded">{word} {children}</small>;

/** Which request this is: what for, who asked and when. */
const Asked = ({ r }: { r: StageRequest }) => <>{r.target === "Passed" ? "Pass" : r.target} request<br />{r.requestedBy}, {when(r.requestedAt)}</>;
const Next = ({ deal }: { deal: DealSummary }) => <>{place(deal)}<br />{nextStep(deal.stage)}</>;
function RequestRow({ deal, r }: { deal: DealSummary; r: StageRequest }) {
  const href = `/deals/${deal.id}/requests/${r.id}`;
  return <Row deal={deal} name={<Link href={href}>{deal.name}</Link>} sub={<Asked r={r} />}
    action={<Link className="button primary small" href={href} aria-label={`Review ${deal.name}`}>Review</Link>} />;
}
/**
 * A deal and the listings that may repeat it. The row is the deal already here, with its own figures. Each listing sits
 * underneath as a proposal: nobody has accepted it, so its name and figures never lead a row.
 */
export function DuplicateRows({ deal, holds }: { deal: DealSummary; holds: Hold[] }) {
  return (
    <>
      <Row deal={deal} issues={<Issues deal={{ ...deal, pendingDuplicates: 0 }} />} />
      {holds.map((h) => { const says = listingSummary(h); return (
        <tr key={h.id} className="proposed">
          <td colSpan={7}>Possible duplicate: <Link href={`/duplicates/${h.id}`}>{h.name}</Link>{listingFigures(h).map((f) => `, ${f}`).join("")}</td>
          <td className="issues"><Line fails={says.fails}>{says.text}</Line>{h.readable && h.facts.some((f) => f.basis === "unstated") && <Line flag>Basis not confirmed</Line>}</td>
          <td className="act"><Link className="button primary small" href={`/duplicates/${h.id}`} aria-label={`Compare ${h.name} with ${deal.name}`}>Compare</Link></td>
        </tr>
      ); })}
    </>
  );
}
function ExpiredRow({ deal, r }: { deal: DealSummary; r: StageRequest }) {
  const asked = r.snapshot.keyFacts.price?.map((v) => v.shown).join(" or ");
  return <Row deal={deal} name={<Link href={`/deals/${deal.id}/requests/${r.id}`}>{deal.name}</Link>} sub={<Asked r={r} />}
    price={asked && asked !== deal.facts.price ? <><Figure deal={deal} field="price" /><Recorded word="Requested at">{asked}</Recorded></> : undefined}
    issues={<><Line>{/^(.+?) changed/.exec(r.statusReason ?? "")?.[0] ?? r.statusReason ?? "Expired"}</Line><Issues deal={deal} /></>} />;
}

const Section = ({ id, title, rows, count = rows.length }: { id: string; title: string; rows: ReactNode[]; count?: number }) => rows.length === 0 ? null : (
  <tbody aria-labelledby={id}><tr className="section"><td colSpan={9}><h2 id={id} tabIndex={-1}>{title}</h2><span className="soft">{count}</span></td></tr>{rows}</tbody>
);

function StatusTable({ m, deals, refresh }: { m: Monday; deals: DealSummary[]; refresh: () => Promise<void> }) {
  const s = sections(m, deals);
  const waiting = s.duplicates.reduce((n, d) => n + d.holds.length, 0);
  const [moved, setMoved] = useState<{ name: string; to: string }>();
  const advance = useAction(async (d: DealSummary, to: string) => {
    setMoved(undefined);
    try { await send(`/api/deals/${d.id}/move`, { to, expectedStage: d.stage }); setMoved({ name: d.name, to }); } finally {
      await refresh();
      // The button may be far below the outcome.
      requestAnimationFrame(() => document.querySelector(".outcome")?.scrollIntoView({ block: "center" }));
    }
  });
  const next = (d: DealSummary) => STAGES[STAGES.indexOf(d.stage) + 1]!;
  const jump = (id: string) => (e: { preventDefault: () => void }) => { e.preventDefault(); const h = document.getElementById(id); h?.scrollIntoView(); h?.focus({ preventScroll: true }); };
  const tile = (name: string, n: number, id: string) => n > 0 ? <a href={`#${id}`} onClick={jump(id)}>{name}<strong>{n}</strong></a> : <div>{name}<strong>0</strong></div>;
  const empty = Object.values(s).every((x: unknown[]) => x.length === 0);
  return (
    <>
      <div className="card tiles">
        {tile("Pending Approval", s.approval.length, "approval")}
        {tile("Duplicate Review", waiting, "duplicate")}
        {tile("Pending Information", s.information.length, "information")}
        {m.stuck.length > 0 ? <Link href="/pipeline?status=stuck">Stuck Deals<strong>{m.stuck.length}</strong></Link> : <div>Stuck Deals<strong>0</strong></div>}
        {tile("New Deals", m.newDeals.length, "new")}
      </div>
      <div className="outcome"><Problem error={advance.error} />
      <p className={moved ? "notice good" : "sr"} role="status">{moved && <span><bdi>{moved.name}</bdi>: {moved.to}</span>}</p></div>
      <div className="card">
        {empty ? <p className="empty">{deals.length ? "No open items" : <>No deals. <Link href="/add">Add Deal</Link></>}</p> : (
          <table className="data ledger">
            <thead><tr><th>Deal</th><th>Stage</th><th className="num">Price</th><th className="num">Cap Rate</th><th className="num">Size (SF)</th><th className="num">Leased</th><th className="num">Days</th><th>Issues</th><th><span className="sr">Action</span></th></tr></thead>
            <Section id="approval" title="Pending Approval" rows={s.approval.map(({ deal, request }) => <RequestRow key={request.id} deal={deal} r={request} />)} />
            <Section id="duplicate" title="Duplicate Review" count={waiting} rows={s.duplicates.map((d) => <DuplicateRows key={d.deal.id} {...d} />)} />
            <Section id="information" title="Pending Information" rows={s.information.map((d) => <Row key={d.id} deal={d} action={<Link className="button secondary small" href={`/deals/${d.id}`} aria-label={`Update ${d.name}`}>Update</Link>} />)} />
            <Section id="advance" title="Ready to Advance" rows={s.advance.map((d) => <Row key={d.id} deal={d} sub={<Next deal={d} />} action={next(d) === "LOI"
              ? <Link className="button secondary small" href={`/deals/${d.id}?move=LOI`} aria-label={`Advance ${d.name} to LOI`}>Advance</Link>
              : <Button small disabled={advance.busy} onClick={() => void advance.run(d, next(d))} aria-label={`Advance ${d.name} to ${next(d)}`}>Advance</Button>} />)} />
            <Section id="outside" title="Outside Buy Box" rows={s.outside.map((d) => <Row key={d.id} deal={d} action={<Link className="button secondary small" href={`/deals/${d.id}?move=Passed`} aria-label={`Pass on ${d.name}`}>Pass</Link>} />)} />
            <Section id="past" title="Stuck Past Underwriting" rows={s.past.map((d) => <Row key={d.id} deal={d} sub={<Next deal={d} />} action={<Link className="button secondary small" href={`/deals/${d.id}`} aria-label={`Open ${d.name}`}>Open</Link>} />)} />
            <Section id="expired" title="Expired Requests" rows={s.expired.map(({ deal, request }) => <ExpiredRow key={request.id} deal={deal} r={request} />)} />
          </table>
        )}
      </div>
    </>
  );
}

export function StatusPage() {
  const monday = useResource<Monday>("/api/monday");
  const all = useResource<DealSummary[]>("/api/deals");
  const refresh = async () => { await Promise.all([monday.refresh(), all.refresh()]); };
  // Shown together or not at all, so counts and rows never come from different moments of loading.
  const both = { data: monday.data && all.data ? { m: monday.data, deals: all.data } : undefined, error: monday.error ?? all.error, at: Math.min(monday.at ?? Infinity, all.at ?? Infinity), refresh };
  return (
    <Load from={both} skeleton={<Bones rows={9} />}>
      {({ m, deals }) => {
        const most = Math.max(1, ...m.counts.map((c) => c.deals));
        return (
          <div className="page">
            <Head title="Deal Status" sub={<p className="soft">{longDate(m.asOf)}</p>}><Link className="button primary" href="/add">Add Deal</Link></Head>
            <StatusTable m={m} deals={deals} refresh={refresh} />
            <div className="three">
              <section className="card" aria-labelledby="stages"><h2 id="stages">Pipeline by Stage</h2>
                <ul className="bars">{STAGES.map((s) => { const n = m.counts.find((c) => c.stage === s)?.deals ?? 0; return <li key={s}><span>{s}</span><i aria-hidden><u style={{ width: `${(n / most) * 100}%` }} /></i><strong>{n}</strong></li>; })}</ul></section>
              <section className="card" aria-labelledby="due"><h2 id="due">Upcoming Deadlines</h2>
                <ul className="list">{m.deadlines.length === 0 ? <li className="soft">None</li> : m.deadlines.map((d) => <li key={d.id}><span><Link href={`/deals/${d.dealId}`}>{d.dealName}</Link><small>{d.label}</small></span><span>{fullDate(d.dueOn)}<small className={d.daysAway < 0 ? "bad" : ""}>{daysAway(d.daysAway)}</small></span></li>)}</ul></section>
              <section className="card" aria-labelledby="new"><h2 id="new" tabIndex={-1}>New Deals</h2>
                <ul className="list">{m.newDeals.length > 0
                  ? m.newDeals.map((d) => <li key={d.id}><span><Link href={`/deals/${d.id}`}>{d.name}</Link><small>{place(d)}</small></span><span>{fullDate(d.receivedOn)}</span></li>)
                  : <><li><span className="soft">Last 7 days</span><span>None</span></li>{m.latestArrival && <li><span><Link href={`/deals/${m.latestArrival.id}`}>{m.latestArrival.name}</Link><small>Last received</small></span><span>{fullDate(m.latestArrival.receivedOn)}</span></li>}</>}</ul></section>
            </div>
          </div>
        );
      }}
    </Load>
  );
}
