"use client";
import { PurchaseScenario } from "./purchase-scenario";
import { useState } from "react";
import type { Report } from "@/lib/dataroom-diligence-report";
import { simulateIndexation } from "@/lib/dataroom-valuation";

const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const eur = (v: number) => money.format(v);

export function IndexationValuation({ audit }: { audit: NonNullable<Report["indexation"]> }) {
  const [rate, setRate] = useState("6");
  const [share, setShare] = useState("100");
  const model = simulateIndexation(audit.rows, rate, share);
  if (!audit.measured) return null;
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-semibold">Simuler la valeur des loyers indexés</summary>
      <div className="mt-3 space-y-4 text-sm">
        <p>
          Simulation interne sur {audit.measured} baux chiffrés parmi {audit.active} baux liés en cours. La
          valeur brute exclut les charges, la vacance et les frais. Le test du prix permet ensuite de déduire
          la vacance et les charges. Les hypothèses sont modifiables et ne sont ni enregistrées ni publiées.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            Taux de capitalisation brut (%)
            <input
              className="mt-1 block w-full rounded-md border bg-background p-2"
              value={rate}
              inputMode="decimal"
              maxLength={6}
              onChange={(e) => setRate(e.target.value)}
            />
          </label>
          <label>
            Part des hausses retenue (%)
            <input
              className="mt-1 block w-full rounded-md border bg-background p-2"
              value={share}
              inputMode="decimal"
              maxLength={6}
              onChange={(e) => setShare(e.target.value)}
            />
          </label>
        </div>
        {!model ? (
          <p role="alert">
            Saisissez un taux de 0,01 à 100 % et une part de 0 à 100 %, avec deux décimales au maximum.
          </p>
        ) : (
          <>
            <p>
              Sur un an, les hausses potentiellement récupérables représentent {eur(model.increase)}. Les
              baisses théoriques ({eur(model.decrease)}) sont retenues intégralement. La part estimée perdue (
              {eur(model.excluded)}) est exclue.
            </p>
            <dl className="grid gap-2 sm:grid-cols-3">
              {(
                [
                  ["Loyers actuels", model.base],
                  ["Variation annuelle", model.change],
                  ["Loyers simulés", model.projected],
                ] as const
              ).map(([label, amount]) => (
                <div key={label} className="min-w-0 rounded-lg bg-muted/50 p-3">
                  <dt className="text-xs text-muted-foreground">{label} HT/an</dt>
                  <dd className="break-words font-semibold tabular-nums">{eur(amount)}</dd>
                </div>
              ))}
            </dl>
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap text-right tabular-nums">
                <caption className="pb-2 text-left">
                  Valeur indicative des loyers annuels divisés par le taux brut
                </caption>
                <thead>
                  <tr>
                    {["Taux", "Avant", "Après", "Variation"].map((h) => (
                      <th scope="col" className="p-2" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {model.scenarios.map((s) => (
                    <tr key={s.rate} className={s.central ? "bg-muted font-semibold" : "border-t"}>
                      <th scope="row" className="p-2">
                        {s.rate.toLocaleString("fr-FR")} %{s.central && " · cible"}
                      </th>
                      <td className="p-2">{eur(s.before)}</td>
                      <td className="p-2">{eur(s.after)}</td>
                      <td className="p-2">{eur(s.delta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details>
              <summary className="cursor-pointer font-medium">
                Contributions par bail, par impact décroissant
              </summary>
              <ul className="divide-y">
                {model.lines.map((l, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                    <span className="break-all">{[l.lease, l.asset].filter(Boolean).join(" · ")}</span>
                    <span className="tabular-nums">{eur(l.change)} HT/an</span>
                  </li>
                ))}
              </ul>
            </details>
            <PurchaseScenario model={model} />
            <p className="text-xs text-muted-foreground">
              Hypothèses illustratives. Vérifiez les clauses et les échéances avant de retenir un montant.
              Cette simulation partielle ne donne ni la valeur de marché du bien ni un montant exigible.
            </p>
          </>
        )}
      </div>
    </details>
  );
}
