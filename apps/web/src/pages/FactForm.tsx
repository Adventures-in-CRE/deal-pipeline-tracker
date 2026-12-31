import type { FactField, NumericField } from "@deal-pipeline/core/values";
import { useRef, useState } from "react";
import { ApiError, send, useAction, type Deal, type Fact } from "../api.ts";
import { isWords, label, today } from "../format.ts";
import { Button, Field, Problem } from "../ui.tsx";

export const EXAMPLES: Record<NumericField, string> = { size_sf: "62,400", suites: "16", leased: "92%", year_built: "1998", clear_height_ft: "18", price: "8,700,000", cap_rate: "6.6%" };
export const UNITS: Partial<Record<FactField, string>> = { size_sf: "Size (SF)", clear_height_ft: "Clear height (ft)", price: "Price ($)", leased: "Leased %" };
/** With `choose`, nothing is preselected and a basis must be picked: this confirms a figure already on file. */
export const Basis = ({ choose, ...props }: { choose?: boolean; name?: string; value?: string; onChange?: (e: { target: { value: string } }) => void }) => (
  <select {...props} required={choose}>{choose ? <option value="" disabled>Select basis</option> : <option value="unstated">Not stated</option>}<option value="in_place">In-place NOI</option><option value="pro_forma">Pro forma NOI</option></select>
);
export const ExpiryNote = ({ deal }: { deal: Deal }) => deal.pendingRequests > 0 ? <p className="soft">Expires the pending approval request.</p> : null;

/**
 * Records one new value with where it came from. With `confirm`, the figure stays and only a cap rate's basis is recorded.
 * The source date starts blank: a guessed date would go into permanent history.
 * What was typed is kept when a save is refused.
 */
export function FactForm({ deal, field, confirm, refresh, onDone, onCancel }: { deal: Deal; field: FactField; confirm?: Fact; refresh: () => Promise<void>; onDone: () => void; onCancel: () => void }) {
  const [form, setForm] = useState({ value: "", street: "", city: "", state: "", source: "", sourceDate: "", relation: "replaces", basis: confirm ? "" : "unstated" });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const [duplicate, setDuplicate] = useState(false);
  // The value on screen when the form opened. A refusal shows the newer one, once.
  const current = deal.facts[field] ?? null;
  const seen = useRef(current);
  const reviewed = useRef(false);
  if (reviewed.current) { seen.current = current; reviewed.current = false; }
  const save = useAction(async (confirmSeparate: boolean) => {
    const { value, street, city, state, source, sourceDate, relation, basis } = form;
    try {
      await send(`/api/deals/${deal.id}/facts`, {
        source, sourceDate, seenValues: { [field]: seen.current }, ...(confirmSeparate ? { confirmSeparate } : {}),
        facts: [field === "address" ? { field, street, city, state }
          : confirm ? { field, value: confirm.value, relation: "replaces", basis }
          : { field, value, relation, ...(field === "cap_rate" ? { basis } : {}) }],
      });
    } catch (e) {
      setDuplicate(e instanceof ApiError && e.code === "DUPLICATE_PROPERTY");
      if (e instanceof ApiError && e.code === "STALE") { await refresh(); reviewed.current = true; }
      throw e;
    }
    onDone();
  });
  const name = label(field);
  return (
    <form className="form" aria-label={confirm ? "Cap rate basis" : `Edit ${name.toLowerCase()}`} onSubmit={(e) => { e.preventDefault(); void save.run(false); }}>
      {field === "address" ? (
        <div className="fields">
          <Field label="Street"><input autoFocus required value={form.street} onChange={set("street")} /></Field>
          <Field label="City"><input value={form.city} onChange={set("city")} /></Field>
          <Field label="State"><input value={form.state} onChange={set("state")} /></Field>
        </div>
      ) : (
        <div className="fields">
          {!confirm && <Field label={`New ${(UNITS[field] ?? name).replace(/^./, (c) => c.toLowerCase())}`} hint={isWords(field, form.value) && "Saved as text. Figure stays missing."}><input autoFocus required placeholder={EXAMPLES[field]} value={form.value} onChange={set("value")} /></Field>}
          {field === "cap_rate" && <Field label="Basis"><Basis choose={!!confirm} value={form.basis} onChange={set("basis")} /></Field>}
          {!confirm && deal.facts[field] && <Field label="Current value"><select value={form.relation} onChange={set("relation")}><option value="replaces">Replace {deal.facts[field]}</option><option value="conflicts">Keep both as a conflict</option></select></Field>}
        </div>
      )}
      <div className="fields">
        <Field label="Source"><input required maxLength={300} placeholder="Rent roll" value={form.source} onChange={set("source")} /></Field>
        <Field label="Source date"><input type="date" required max={today()} value={form.sourceDate} onChange={set("sourceDate")} /></Field>
      </div>
      <ExpiryNote deal={deal} />
      <Problem error={save.error}>{duplicate && <Button small busy={save.busy} onClick={() => void save.run(true)}>Separate Deal</Button>}</Problem>
      <div className="row"><Button kind="primary" type="submit" busy={save.busy}>Save</Button><Button onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}
