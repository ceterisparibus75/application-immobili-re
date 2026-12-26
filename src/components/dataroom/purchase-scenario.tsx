"use client";
import { useState } from "react";
import { testPurchase, type simulateIndexation } from "@/lib/dataroom-valuation";

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const eur = (v: number) => euros.format(v);
const pct = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " %";
const fields = {
  price: "Prix étudié pour les baux chiffrés (€)",
  expense: "Charges annuelles non récupérables (€)",
  vacancy: "Vacance estimée (%)",
  target: "Rendement net visé (%)",
};

export function PurchaseScenario({ model }: { model: NonNullable<ReturnType<typeof simulateIndexation>> }) {
  const [values, set] = useState({ price: "", expense: "0", vacancy: "0", target: "5" });
  const result = testPurchase(model, values.price, values.expense, values.vacancy, values.target);
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-semibold">Tester un prix d’acquisition</summary>
      <p className="mt-2">
        Saisissez uniquement le prix et les charges correspondant aux {model.lines.length} baux chiffrés. Le
        revenu net annuel déduit la vacance puis les charges fixes, hors financement, fiscalité et frais
        d’acquisition.
      </p>
      <div className="my-3 grid gap-3 sm:grid-cols-2">
        {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
          <label key={k}>
            {fields[k]}
            <input
              className="mt-1 block w-full rounded-md border bg-background p-2"
              autoComplete="off"
              inputMode="decimal"
              maxLength={18}
              value={values[k]}
              onChange={(e) => set({ ...values, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      {!result ? (
        values.price && (
          <p role="alert">
            Vérifiez le prix positif, les charges positives ou nulles, la vacance entre 0 et 100 % et le
            rendement visé entre 0,01 et 100 %. Deux décimales au maximum.
          </p>
        )
      ) : (
        <div className="space-y-2" aria-live="polite">
          <dl className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["Avant indexation", result.before, result.beforeYield],
                ["Après simulation", result.after, result.afterYield],
              ] as const
            ).map(([label, net, yieldPct]) => (
              <div className="rounded-lg bg-muted/50 p-3" key={label}>
                <dt>{label}</dt>
                <dd className="font-semibold tabular-nums">
                  {eur(net)} nets/an · {pct(yieldPct)}
                </dd>
              </div>
            ))}
          </dl>
          <p>
            Revenu net requis de {eur(result.required)} par an. {result.margin >= 0 ? "Marge" : "Manque"} de{" "}
            {eur(Math.abs(result.margin))} dans le scénario retenu.
          </p>
          <p>
            {result.maximumPrice > 0
              ? "Prix compatible avec le rendement visé au revenu simulé · " + eur(result.maximumPrice)
              : "Aucun prix positif compatible avec le revenu simulé."}
          </p>
          <p className="font-semibold">
            {result.minimumShare === null
              ? "Objectif hors d’atteinte. Même avec toutes les hausses, il manque " +
                eur(result.deficit) +
                " par an."
              : result.minimumShare === 0
                ? "Objectif atteint sans hausse, baisses incluses."
                : "Part minimale des hausses à réaliser pour atteindre l’objectif · " +
                  pct(result.minimumShare)}
          </p>
        </div>
      )}
    </details>
  );
}
