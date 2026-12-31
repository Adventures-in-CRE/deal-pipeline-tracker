import { STAGES, type FactField, type Stage } from "@deal-pipeline/core/values";
import { Check as Tick, Database, Flag, Question, Robot, User, WarningCircle, XCircle } from "@phosphor-icons/react";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link } from "wouter";
import type { ApiError, BuyBoxResult, Check, Deal, DealSummary, Fact, Resource } from "./api.ts";
import { checkName, count, RESULT, shortDate, time, when } from "./format.ts";
import { activeFacts, checkOf, FIELD_OF, issueLines } from "./logic.ts";

export function Button({ kind = "secondary", small, busy, children, ...props }: { kind?: "primary" | "secondary" | "quiet"; small?: boolean; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={`button ${kind}${small ? " small" : ""}`} disabled={props.disabled || busy} aria-busy={busy || undefined}>{busy ? "Saving" : children}</button>;
}
/** Puts the keyboard back on the control that opened a form once the form is gone. */
export const refocus = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

type Tone = "good" | "warn" | "bad";
export const Chip = ({ tone, icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) => <span className={`chip ${tone ?? ""}`}>{icon ?? (tone === "good" ? <Tick weight="bold" aria-hidden /> : tone === "bad" ? <XCircle weight="fill" aria-hidden /> : tone === "warn" ? <Question weight="fill" aria-hidden /> : null)}{children}</span>;
export const BasisChip = () => <Chip tone="warn" icon={<Flag weight="fill" aria-hidden />}>Basis not confirmed</Chip>;
export const Result = ({ value }: { value: BuyBoxResult }) => <Chip tone={value === "pass" ? "good" : value === "fail" ? "bad" : "warn"}>{RESULT[value]}</Chip>;
export const BasisMark = () => <span className="mark" title="Basis not confirmed"><Flag weight="fill" aria-hidden /><span className="sr">Basis not confirmed</span></span>;

export const Line = ({ fails, flag, children }: { fails?: boolean; flag?: boolean; children: ReactNode }) => (
  <span className={`issue ${fails ? "bad" : "warn"}`}>{fails ? <XCircle weight="fill" aria-hidden /> : flag ? <Flag weight="fill" aria-hidden /> : <Question weight="fill" aria-hidden />}<span>{children}</span></span>
);
export const Issues = ({ deal }: { deal: DealSummary }) => <>{issueLines(deal).map((l) => <Line key={l.text} fails={l.fails}>{l.text}</Line>)}{deal.flags.map((f) => <Line key={f} flag>{f}</Line>)}{deal.pendingDuplicates > 0 && <Line>Possible duplicate</Line>}</>;

/** The stage a deal has reached. Passed is a way out from any stage, so it is a state of its own and never a step. */
export function StageTrack({ stage, target }: { stage: Stage; target?: Stage }) {
  if (stage === "Passed") return <p className="card passed"><XCircle weight="fill" aria-hidden />Passed</p>;
  const at = STAGES.indexOf(stage);
  return (
    <>
      <ol className={`track${target && target !== "Passed" ? " asking" : ""}`} aria-label="Stage">
        {STAGES.filter((s) => s !== "Passed").map((s, i) => <li key={s} className={s === target ? "target" : i === at ? "at" : i < at ? "done" : ""} aria-current={i === at ? "step" : undefined}><span>{s}{s === target && " (requested)"}</span></li>)}
      </ol>
      {target && target !== "Passed" && <p className="now" aria-hidden>Now: <strong>{stage}</strong>. Requested: <strong>{target}</strong></p>}
      {target === "Passed" && <p className="requested"><Chip tone="warn" icon={<Flag weight="fill" aria-hidden />}>Requested: Passed</Chip></p>}
    </>
  );
}

const LIST_CHECK: Partial<Record<FactField, string>> = { price: "Price", cap_rate: "Cap rate", size_sf: "Size", leased: "Leased" };
/** One figure in a list. A failing, missing or disputed figure is marked where it sits, never by color alone. */
export function Figure({ deal, field }: { deal: Pick<DealSummary, "facts" | "issues" | "flags">; field: FactField }) {
  const shown = deal.facts[field];
  if (shown === undefined) return <span className="warn">Missing</span>;
  const text = field === "size_sf" ? shown.replaceAll(" SF", "") : shown;
  const result = deal.issues.find((i) => i.label === LIST_CHECK[field])?.result;
  return (
    <>
      {field === "cap_rate" && deal.flags.includes("Basis not confirmed") && <><BasisMark />{" "}</>}
      {result === "fail" ? <span className="bad"><XCircle weight="fill" aria-hidden /><span className="sr">Outside buy box:</span> {text}</span>
        : result === "needs_info" ? <span className="warn wrap">{text.split(" or ").map((t, i) => <span key={t} className="each">{i > 0 && <span className="or"> or </span>}{t}</span>)}</span>
        : text}
    </>
  );
}
export const Days = ({ deal }: { deal: DealSummary }) => <>{deal.stuck && <><Chip>Stuck</Chip>{" "}</>}<span className="days">{deal.daysInStage}</span></>;

export const Actor = ({ type, children }: { type: "person" | "agent" | "system"; children: ReactNode }) => {
  const Icon = type === "person" ? User : type === "agent" ? Robot : Database;
  return <span className="actor"><Icon aria-hidden /><span className="sr">{type === "person" ? "Person: " : type === "agent" ? "Agent: " : "System: "}</span>{children}</span>;
};

/** The four figures a deal is judged on first. */
export function Metrics({ items }: { items: { name: string; shown: string | undefined; check: Check | undefined }[] }) {
  return (
    <dl className="card metrics">
      {items.map(({ name, shown, check }) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd className={shown === undefined || check?.result === "needs_info" ? "warn" : check?.result === "fail" ? "bad" : ""}>
            {check?.result === "fail" && <><XCircle weight="fill" aria-hidden /><span className="sr">Outside buy box:</span>{" "}</>}{shown?.replaceAll(" SF", "") ?? "Missing"}
            {check?.flag && <BasisChip />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const status = (c: Check) => c.result === "pass" ? <Chip tone="good">Meets</Chip> : c.result === "fail" ? <Chip tone="bad">Outside</Chip>
  : <Chip tone="warn">{c.reason?.startsWith("Sources disagree") ? "Conflict" : c.reason?.startsWith("Only a pro forma") ? "Pro forma" : c.reason?.startsWith("The source says") ? "Not stated" : "Missing"}</Chip>;

/**
 * Every buy box check with the figure used, the requirement, and where the figure came from.
 * `sources` gives the facts behind each field; `edit` adds an Edit control and the form it opens.
 */
export function BuyBox({ checks, sources, edit }: {
  checks: Check[];
  sources: (field: FactField) => Fact[];
  edit?: { open: FactField | undefined; start: (f: FactField) => void; form: ReactNode; earlier: (f: FactField) => Fact[] };
}) {
  return (
    <section className="card" aria-labelledby="box">
      <h2 id="box">Buy Box</h2>
      <table className="data box">
        <thead><tr><th>Criterion</th><th>Deal</th><th>Requirement</th><th>Source</th><th>Status</th>{edit && <th><span className="sr">Edit</span></th>}</tr></thead>
        <tbody>
          {Object.entries(FIELD_OF).flatMap(([key, field]) => {
            const c = checkOf(checks, key);
            if (!c) return [];
            const from = field ? sources(field) : [], earlier = field && edit ? edit.earlier(field) : [], name = checkName(c);
            return [
              <tr key={key}>
                <th scope="row">{name}</th>
                <td className="value">{c.flag && <><BasisMark />{" "}</>}<span className={c.result === "fail" ? "bad" : c.result === "needs_info" ? "warn" : ""}>{(key === "type" ? c.valueUsed?.replace(/ suites?$/, "") : c.valueUsed) ?? "Missing"}</span>
                  {earlier.length > 0 && <details><summary>{count(earlier.length, "earlier value")}</summary>{earlier.map((f) => <small key={f.id}>{f.shown}, <bdi>{f.source}</bdi>, {shortDate(f.sourceDate)}</small>)}</details>}</td>
                <td className="rule">{key === "market" && c.result !== "fail" ? "Target states" : c.rule.replace(", in-place", " in-place")}</td>
                <td className={`source${from.length > 1 ? " many" : ""}`}>{field ? (from.length ? from.map((f) => <span key={f.id}><bdi>{f.source}</bdi>, {shortDate(f.sourceDate)}</span>) : "None") : "Calculated"}</td>
                <td className="status">{status(c)}</td>
                {edit && <td className="act">{field && edit.open !== field && <Button kind="quiet" id={`edit-${field}`} onClick={() => edit.start(field)} aria-label={`Edit ${field === "address" ? "address" : name.toLowerCase()}`}>Edit</Button>}</td>}
              </tr>,
              ...(edit && field && edit.open === field ? [<tr key={`${key}-form`} className="form-row"><td colSpan={6}>{edit.form}</td></tr>] : []),
            ];
          })}
        </tbody>
      </table>
    </section>
  );
}
/** A note, with where it came from, who added it and when. */
export const NoteItem = ({ n }: { n: Deal["notes"][number] }) => <li><span><span className="body">{n.body}</span><small>{n.source && <><bdi>{n.source}</bdi>. </>}{n.by}, {when(n.at)}</small></span></li>;
export const currentSources = (deal: Deal) => (field: FactField) => activeFacts(deal, field);

const firstPath = location.pathname;
let navigated = false;
/** The page title. Takes focus after navigation so keyboard and screen reader users land in the right place. */
export function Title({ children, tab }: { children: ReactNode; tab: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = `${tab} | Deal Pipeline`; }, [tab]);
  useEffect(() => {
    // Not on first load, where focus belongs at the top of the page.
    navigated ||= location.pathname !== firstPath;
    if (navigated && (document.activeElement === document.body || document.activeElement === null)) ref.current?.focus({ preventScroll: true });
  }, []);
  return <h1 ref={ref} tabIndex={-1}>{children}</h1>;
}
export const Head = ({ crumb, title, tab, sub, children }: { crumb?: { href: string; name: string }; title: string; tab?: string; sub?: ReactNode; children?: ReactNode }) => (
  <>
    {crumb && <p className="crumb"><Link href={crumb.href}>{crumb.name}</Link></p>}
    <div className="head"><div><Title tab={tab ?? title}>{title}</Title>{sub}</div>{children && <div className="row">{children}</div>}</div>
  </>
);

export const Problem = ({ error, children }: { error: ApiError | undefined; children?: ReactNode }) => error ? (
  <div className="notice bad" role="alert"><WarningCircle weight="fill" aria-hidden /><p>{error.message}</p>{error.code === "SIGN_IN_REQUIRED" ? <Button small onClick={() => location.reload()}>Reload</Button> : children}</div>
) : null;

export const NotFound = () => <div className="page"><Head title="Page Not Found" /><p><Link className="button secondary" href="/pipeline">Deal Pipeline</Link></p></div>;

/** Loading, failed, out-of-date and ready states for a page's data. */
export function Load<T>({ from, skeleton, children }: { from: Resource<T>; skeleton: ReactNode; children: (data: T) => ReactNode }) {
  const retry = <Button small onClick={() => void from.refresh()}>Try Again</Button>;
  if (from.data === undefined) {
    if (from.error?.code === "NOT_FOUND" || from.error?.code === "INVALID") return <NotFound />;
    return from.error ? <div className="page"><Head title="Data Unavailable" /><Problem error={from.error}>{retry}</Problem></div> : <div className="page" role="status" aria-label="Loading"><h1 className="sr">Loading</h1>{skeleton}</div>;
  }
  return (
    <>
      {from.error && (
        <div className="page stale"><div className="notice warn" role="status">
          <WarningCircle weight="fill" aria-hidden /><p>{from.error.message} Data from {time(from.at ?? 0)}.</p>
          {from.error.code === "SIGN_IN_REQUIRED" ? <Button small onClick={() => location.reload()}>Reload</Button> : retry}
        </div></div>
      )}
      {children(from.data)}
    </>
  );
}
export const Bones = ({ rows = 6 }: { rows?: number }) => <div className="bones" aria-hidden><i className="title" /><div className="card">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div></div>;

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small role="status">{hint}</small>}</label>;
}
export const Side = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => <section className="card" aria-labelledby={id}><h2 id={id}>{title}</h2>{children}</section>;
