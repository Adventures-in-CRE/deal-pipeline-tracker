import { FIELD_LABELS, NUMERIC_FIELDS, type NumericField } from "@deal-pipeline/core/values";
import type { ProposeResult } from "@deal-pipeline/core";
import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { send, useAction } from "../api.ts";
import { carry } from "../warnings.ts";
import { isWords, today } from "../format.ts";
import { Button, Field, Head, Problem } from "../ui.tsx";
import { Basis, EXAMPLES, UNITS } from "./FactForm.tsx";

const ORDER: NumericField[] = ["price", "cap_rate", ...NUMERIC_FIELDS.filter((f) => f !== "price" && f !== "cap_rate")];
function Figure({ field }: { field: NumericField }) {
  const [text, setText] = useState("");
  return <Field label={UNITS[field] ?? FIELD_LABELS[field]} hint={isWords(field, text) && "Saved as text. Figure stays missing."}><input name={field} autoComplete="off" placeholder={EXAMPLES[field]} value={text} onChange={(e) => setText(e.target.value)} /></Field>;
}

export function AddDeal() {
  const [, go] = useLocation();
  const add = useAction(async (form: FormData) => {
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const result = await send<ProposeResult>("/api/deals", {
      name: text("name"), receivedOn: text("receivedOn"), source: text("source"), notes: text("notes") || null,
      facts: [
        ...(text("street") || text("city") || text("state") ? [{ field: "address", street: text("street"), city: text("city"), state: text("state") }] : []),
        ...NUMERIC_FIELDS.filter((f) => text(f)).map((f) => ({ field: f, value: text(f), ...(f === "cap_rate" ? { basis: text("basis") } : {}) })),
      ],
    });
    carry();
    go(result.outcome === "created" ? `/deals/${result.dealId}` : `/duplicates/${result.holdId}`);
  });
  return (
    <div className="page">
      <Head crumb={{ href: "/pipeline", name: "Pipeline" }} title="Add Deal" />
      <form className="card add" onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void add.run(new FormData(e.currentTarget)); }}>
        <div className="w2"><Field label="Deal name"><input name="name" required maxLength={200} /></Field></div>
        <Field label="Source"><input name="source" required maxLength={300} placeholder="Broker email" /></Field>
        <Field label="Date received"><input name="receivedOn" type="date" required defaultValue={today()} max={today()} /></Field>
        <div className="w2"><Field label="Street address"><input name="street" maxLength={200} autoComplete="off" /></Field></div>
        <Field label="City"><input name="city" maxLength={100} autoComplete="off" /></Field>
        <Field label="State"><input name="state" maxLength={50} autoComplete="off" /></Field>
        {ORDER.slice(0, 2).map((f) => <Figure key={f} field={f} />)}
        <Field label="Cap rate basis"><Basis name="basis" /></Field>
        {ORDER.slice(2).map((f) => <Figure key={f} field={f} />)}
        <div className="all"><Field label="Notes"><textarea name="notes" rows={3} maxLength={10000} /></Field></div>
        <div className="all"><Problem error={add.error} /><Button kind="primary" type="submit" busy={add.busy}>Add Deal</Button></div>
      </form>
    </div>
  );
}
