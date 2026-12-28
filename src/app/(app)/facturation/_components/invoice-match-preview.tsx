"use client";

import { useState } from "react";
import { formatCurrencyAmountFr } from "@/lib/invoice-kpis";
import { documents, example, invoiceCents, movements, previewMatch, receipts } from "@/lib/invoice-match-preview";

const euros = (cents: number) => formatCurrencyAmountFr(cents / 100);
const field = "mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm";

export function InvoiceMatchPreview() {
  const [scenario, setScenario] = useState(example);
  const result = previewMatch(scenario);

  function choice(key: "document" | "receipt" | "movement", label: string, values: Record<string, string>) {
    return (
      <label className="min-w-0">{label}
        <select className={field} value={scenario[key]}
          onChange={event => setScenario({ ...scenario, [key]: event.target.value })}>
          {Object.entries(values).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    );
  }

  return (
    <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Simuler un rapprochement de pièces et de versements</summary>
      <p className="my-3">Exemple fictif uniquement · Facture F-01 de {euros(invoiceCents)} TTC. Aucun enregistrement, paiement ni envoi.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {choice("document", "Deuxième pièce", documents)}
        {scenario.document === "replacement" && choice("receipt", "Preuve de remise", receipts)}
        {(["first", "second"] as const).map(key => (
          <label key={key}>{key === "first" ? "V-01 confirmé (€)" : "Deuxième montant observé (€)"}
            <input className={field} inputMode="decimal" autoComplete="off" value={scenario[key]}
              onChange={event => setScenario({ ...scenario, [key]: event.target.value })} />
          </label>
        ))}
        {choice("movement", "Origine du deuxième montant", movements)}
      </div>
      <div role="status" className="my-3 space-y-2 rounded-lg bg-muted p-3">
        {result ? (
          <>
            <p className="font-semibold tabular-nums">
              {result.review.length ? "À vérifier · " : ""}
              Retenu {euros(result.paid)} · {result.balance < 0 ? "Excédent" : "Reste dû"} {euros(Math.abs(result.balance))}
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {[...result.review, ...result.notes].map(note => <li key={note}>{note}</li>)}
            </ul>
          </>
        ) : "Saisissez deux montants positifs, jusqu’à huit chiffres avant la virgule et deux décimales."}
      </div>
      <button type="button" className="underline" onClick={() => setScenario(example)}>Réinitialiser l’exemple</button>
    </details>
  );
}
