import { STAGES, type FactField } from "@deal-pipeline/core/values";
import { CaretDown, CaretUp } from "@phosphor-icons/react";
import { useDeferredValue } from "react";
import { Link, useSearchParams } from "wouter";
import { useResource, type DealSummary } from "../api.ts";
import { RESULT, shortDate } from "../format.ts";
import { Bones, Chip, Days, Figure, Head, Load, Result } from "../ui.tsx";

const place = (d: DealSummary) => d.facts.address?.split(", ").slice(-2).join(", ") ?? "Address missing";
const figure = (s: string | undefined) => { const m = /[\d,.]+/.exec(s ?? ""); return m ? Number(m[0].replaceAll(",", "")) : -1; };
const SORTS: Record<string, { label: string; num?: boolean; by: (d: DealSummary) => string | number }> = {
  name: { label: "Deal", by: (d) => d.name.toLowerCase() },
  stage: { label: "Stage", by: (d) => STAGES.indexOf(d.stage) },
  price: { label: "Price", num: true, by: (d) => figure(d.facts.price) },
  cap: { label: "Cap Rate", num: true, by: (d) => figure(d.facts.cap_rate) },
  size: { label: "Size (SF)", num: true, by: (d) => figure(d.facts.size_sf) },
  leased: { label: "Leased", num: true, by: (d) => figure(d.facts.leased) },
  received: { label: "Received", num: true, by: (d) => d.receivedOn },
  days: { label: "Days", num: true, by: (d) => d.daysInStage },
  box: { label: "Buy Box", by: (d) => ["fail", "needs_info", "pass"].indexOf(d.buyBox) },
};
const MENU = [["received-down", "Newest"], ["days-down", "Days in stage"], ["price-down", "Price"], ["cap-down", "Cap rate"], ["name-up", "Name"]] as const;

const Tags = ({ deal }: { deal: DealSummary }) => <div className="chips"><Result value={deal.buyBox} />{deal.pendingRequests > 0 && <Chip>Pending approval</Chip>}{deal.pendingDuplicates > 0 && <Chip>Possible duplicate</Chip>}</div>;

function Table({ deals, sort, setSort }: { deals: DealSummary[]; sort: [string, boolean]; setSort: (s: string) => void }) {
  const [key, down] = sort;
  const cell = (d: DealSummary, field: FactField, name: string) => <td className={`num ${name}`}><Figure deal={d} field={field} /></td>;
  return (
    <div className="card"><table className="data pipeline">
      <thead><tr>{Object.entries(SORTS).map(([k, c]) => (
        <th key={k} className={c.num ? "num" : ""} aria-sort={k === key ? (down ? "descending" : "ascending") : undefined}>
          <button type="button" onClick={() => setSort(`${k}-${(k === key ? !down : Boolean(c.num)) ? "down" : "up"}`)}>{c.label}{k === key && (down ? <CaretDown weight="bold" aria-hidden /> : <CaretUp weight="bold" aria-hidden />)}</button>
        </th>
      ))}</tr></thead>
      <tbody>{deals.map((d) => (
        <tr key={d.id}>
          <th scope="row"><Link href={`/deals/${d.id}`}>{d.name}</Link><small>{place(d)}</small></th>
          <td className="stage">{d.stage}</td>
          {cell(d, "price", "price")}{cell(d, "cap_rate", "cap")}{cell(d, "size_sf", "size")}{cell(d, "leased", "leased")}
          <td className="num received">{shortDate(d.receivedOn)}</td><td className="num"><Days deal={d} /></td><td className="issues"><Tags deal={d} /></td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}
function Board({ deals, stages }: { deals: DealSummary[]; stages: readonly string[] }) {
  return (
    <div className="board" tabIndex={0} role="group" aria-label="Board">
      {stages.map((stage) => {
        const here = deals.filter((d) => d.stage === stage);
        return (
          <section key={stage} className={here.length ? "" : "none"} aria-labelledby={`s-${stage}`}>
            <h2 id={`s-${stage}`}>{stage}<span className="soft">{here.length}</span></h2>
            <ul>{here.map((d) => (
              <li key={d.id} className="card"><Link href={`/deals/${d.id}`}>{d.name}</Link><small>{place(d)}</small>
                <p className="figures"><span className="price"><Figure deal={d} field="price" /></span><span className="cap"><Figure deal={d} field="cap_rate" /></span></p>
                <Tags deal={d} />{d.stuck && <Chip>Stuck {d.daysInStage} days</Chip>}</li>
            ))}</ul>
          </section>
        );
      })}
    </div>
  );
}

export function PipelinePage() {
  const from = useResource<DealSummary[]>("/api/deals");
  const [params, setParams] = useSearchParams();
  const text = params.get("q") ?? "", status = params.get("status") ?? "", stage = params.get("stage") ?? "", board = params.get("view") === "board", order = params.get("sort") ?? "received-down";
  const set = (key: string, value: string) => setParams((p) => { const n = new URLSearchParams(p); if (value) n.set(key, value); else n.delete(key); return n; }, { replace: true });
  const search = useDeferredValue(text.trim().toLowerCase());
  const [key = "", way] = order.split("-"), sort: [string, boolean] = SORTS[key] ? [key, way === "down"] : ["received", true];
  return (
    <Load from={from} skeleton={<Bones rows={12} />}>
      {(all) => {
        const by = SORTS[sort[0]]!.by;
        const deals = all
          .filter((d) => (!stage || d.stage === stage) && (!status || (status === "stuck" ? d.stuck : d.buyBox === status)) && (!search || `${d.name} ${d.facts.address ?? ""} ${d.source}`.toLowerCase().includes(search)))
          .toSorted((a, b) => { const x = by(a), y = by(b); return (x < y ? -1 : x > y ? 1 : 0) * (sort[1] ? -1 : 1) || a.name.localeCompare(b.name); });
        return (
          <div className="page">
            <Head title="Deal Pipeline"><Link className="button primary" href="/add">Add Deal</Link></Head>
            <div className="tabs" role="group" aria-label="Stage">
              {["", ...STAGES].map((s) => <button key={s} type="button" aria-pressed={stage === s} onClick={() => set("stage", s)}>{s || "All"} <span>{s ? all.filter((d) => d.stage === s).length : all.length}</span></button>)}
            </div>
            <div className="tools">
              <input type="search" aria-label="Search deals" placeholder="Search" value={text} onChange={(e) => set("q", e.target.value)} />
              <select aria-label="Status" value={status} onChange={(e) => set("status", e.target.value)}><option value="">All statuses</option>{Object.entries(RESULT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}<option value="stuck">Stuck</option></select>
              <select aria-label="Sort" value={order} onChange={(e) => set("sort", e.target.value)}>{MENU.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{!MENU.some(([v]) => v === order) && <option value={order}>{SORTS[sort[0]]!.label}</option>}</select>
              <div className="toggle" role="group" aria-label="View"><button type="button" aria-pressed={!board} onClick={() => set("view", "")}>Table</button><button type="button" aria-pressed={board} onClick={() => set("view", "board")}>Board</button></div>
              <span className="sr" role="status">{deals.length} of {all.length} deals</span>
            </div>
            {all.length === 0 ? <p className="card empty">No deals. <Link href="/add">Add Deal</Link></p>
              : deals.length === 0 ? <p className="card empty">No matching deals <Button onClick={() => setParams(board ? { view: "board" } : {}, { replace: true })} /></p>
              : board ? <Board deals={deals} stages={stage ? [stage] : STAGES} /> : <Table deals={deals} sort={sort} setSort={(s) => set("sort", s)} />}
          </div>
        );
      }}
    </Load>
  );
}
const Button = ({ onClick }: { onClick: () => void }) => <button type="button" className="button quiet" onClick={onClick}>Clear filters</button>;
