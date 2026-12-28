"use client";

import { useState } from "react";
import { compareSale, example, type Scenario } from "./sale-model";

const euro = (cents: number) => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const button = "rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";

export function SaleComparison() {
  const [draft, setDraft] = useState(example);
  const [history, setHistory] = useState<{ draft: Scenario; time: string }[]>([]);
  const result = compareSale(draft);
  function field(key: keyof Scenario, label: string) {
    return (
      <label className="block text-sm">
        {label} (€)
        <input className="mt-1 block w-full min-w-0 rounded-md border bg-background px-3 py-2"
          autoComplete="off" inputMode="decimal" value={draft[key]}
          onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
      </label>
    );
  }
  function remember() {
    if (!result) return;
    const time = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
    setHistory(items => items.length >= 20 || items.at(-1)?.draft === draft ? items : [...items, { draft, time }]);
  }
  return (
    <details className="rounded-xl border bg-card p-5">
      <summary className="cursor-pointer font-semibold">Comparer deux offres de cession</summary>
      <div className="mt-4 space-y-4">
        <p className="text-sm text-muted-foreground">Simulation fictive à une même date. Aucun montant ne provient du dossier. Aucune offre ne sera transmise ni acceptée.</p>
        <div className="grid gap-3 md:grid-cols-3">
          {field("rent", "Loyers annuels hors charges")}
          {field("expenses", "Dépenses annuelles du propriétaire")}
          {field("debt", "Dette à rembourser")}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {(["A", "B"] as const).map(letter => (
            <fieldset key={letter} className="min-w-0 space-y-3 rounded-lg border p-4">
              <legend className="px-1 font-medium">Offre {letter}</legend>
              {field(`price${letter}`, `Prix proposé ${letter}`)}
              {field(`costs${letter}`, `Frais vendeur et indemnités ${letter}`)}
              {result && <div className="rounded-md bg-muted p-3 text-sm tabular-nums">
                <p>{result[letter].net < 0 ? "À financer" : "Solde avant impôt"}</p>
                <strong className="text-xl">{euro(Math.abs(result[letter].net))}</strong>
                <p>Rendement net sur le prix proposé {result[letter].yieldRate.toLocaleString("fr-FR", { style: "percent", minimumFractionDigits: 2 })}</p>
              </div>}
            </fieldset>
          ))}
        </div>
        {result ? <div role="status">
          <strong>{result.difference === 0 ? "Soldes identiques" :
            `Solde supérieur de ${euro(Math.abs(result.difference))} pour l’offre ${result.difference > 0 ? "A" : "B"}`}</strong>
          <p className="text-sm">Le rendement rapporte le revenu annuel après dépenses ({euro(result.annual)}) au prix proposé. Le solde retranche les frais et la dette du prix. Fiscalité, délais et conditions suspensives restent à étudier.</p>
        </div> : <p role="alert">Renseignez des montants positifs ou nuls, sans espaces, avec 12 chiffres maximum avant la virgule et deux décimales au plus. Les prix doivent dépasser zéro.</p>}
        <p className="text-sm text-muted-foreground">Historique temporaire de cette fiche, limité à 20 versions. Fermer ou recharger la page efface les simulations.</p>
        <button type="button" className={button} disabled={!result || history.length >= 20 || history.at(-1)?.draft === draft} onClick={remember}>
          Mémoriser cette comparaison
        </button>
        <ol className="space-y-2">
          {history.map(({ draft: saved, time }, index) => (
            <li key={index} className="flex flex-wrap items-center gap-2 text-sm">
              <button type="button" className={button} onClick={() => setDraft(saved)}>Revoir la version {index + 1}</button>
              {time} (Paris) · Prix A {saved.priceA} € · Prix B {saved.priceB} €
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
