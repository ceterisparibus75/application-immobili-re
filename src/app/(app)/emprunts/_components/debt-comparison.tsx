"use client";

import { useState } from "react";
import { simulateDebt, type Offer, type Project } from "@/lib/acquisition-debt";

const example: Project = { cash: "160000", date: "2027-01-31", price: "500000", value: "500000", works: "30000", income: "36000" };
const offerA: Offer = { grace: "0", amount: "400000", rate: "3,5", insurance: "0,24", months: "240" };
const offerB = { ...offerA, rate: "5,5" };
const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const unknown = "Non calculable";
const euro = (value: number | null) => value === null ? unknown : currency.format(value);
const ratio = (value: number | null, unit: string) => value === null ? unknown :
  value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + unit;

function fields<T extends Project | Offer>(values: T, labels: Record<keyof T, string>, set: (next: T) => void) {
  return (Object.keys(labels) as Array<keyof T>).map(key => (
    <label key={String(key)} className="grid gap-1">
      {labels[key]}
      <input className="w-full min-w-0 rounded border bg-background p-2" maxLength={14}
        type={key === "date" ? "date" : "text"} inputMode={key === "date" ? undefined : "decimal"}
        value={String(values[key] ?? "")} onChange={event => set({ ...values, [key]: event.target.value })} />
    </label>
  ));
}

type Projection = NonNullable<NonNullable<ReturnType<typeof simulateDebt>>["projection"]>;
const day = (iso: string) => iso.split("-").reverse().join("/");
const money = (amount: number | null) => euro(amount === null ? null : amount / 100);

function Horizon({ title, rows }: { title: string; rows: Projection["weeks"] }) {
  const last = rows[rows.length - 1];
  const sum = (key: "principal" | "interest" | "insurance" | "total" | "count") =>
    rows.reduce((total, row) => total + row[key], 0);
  return (
    <section className="space-y-1 rounded-md bg-muted/40 p-3 tabular-nums">
      <h4 className="font-semibold">{title} · disponible {money(last.balance)}</h4>
      <p>Avant le {day(last.end)} · {sum("count")} échéance(s) · {money(sum("total"))}</p>
      <p>Capital {money(sum("principal"))} · Intérêts {money(sum("interest"))} · Assurance {money(sum("insurance"))}</p>
      {last.balance !== null && last.balance < 0 && <p className="font-medium text-destructive">Manque à financer hors recettes futures.</p>}
      <details>
        <summary className="cursor-pointer">Détail des périodes</summary>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right text-xs [&_td]:p-1">
            <thead><tr><th>À partir du</th><th>Dette à payer</th><th>Solde final</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.from}>
              <td>{day(row.from)}</td><td>{money(row.total)}</td><td>{money(row.balance)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function OfferPanel({ name, project, offer, set }: {
  name: string; project: Project; offer: Offer; set: (next: Offer) => void;
}) {
  const result = simulateDebt(project, offer, name);
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
      <legend className="px-1 font-semibold">{name}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {fields(offer, { amount: "Capital (€)", rate: "Taux annuel (%)", insurance: "Assurance annuelle (%)", months: "Durée totale (mois)", grace: "Dont différé de capital (mois)" }, set)}
      </div>
      {!result ? <p role="status">Non calculable. Vérifiez la date, le capital positif, les taux de 0 à 100 % et la durée de 1 à 600 mois entiers. Le différé doit être entier, positif ou nul et inférieur à la durée.</p> : <>
        <dl className="grid grid-cols-[1fr_auto] gap-2 tabular-nums">
          <dt>Apport initial hors frais</dt><dd>{euro(result.upfront)}</dd>
          <dt>Trésorerie après apport</dt><dd>{euro(result.afterPurchase)}</dd>
          <dt>Première échéance</dt><dd>{euro(result.schedule[0].totalPayment)}</dd>
          <dt>Dette à servir en année 1</dt><dd>{euro(result.service)}</dd>
          <dt>Revenu restant en année 1</dt><dd className="font-semibold">{euro(result.annualCash)}</dd>
          <dt>Couverture (DSCR)</dt><dd>{ratio(result.dscr, " ×")}</dd>
          <dt>Dette / valeur (LTV)</dt><dd>{ratio(result.ltv, " %")}</dd>
          <dt>Intérêts et assurance sur la durée</dt><dd>{euro(result.cost)}</dd>
        </dl>
        {result.projection && <>
          <Horizon title="13 semaines" rows={result.projection.weeks} />
          <Horizon title="12 mois" rows={result.projection.months} />
        </>}
        {result.annualCash !== null && result.annualCash < 0 && <p>Le revenu ne couvre pas les échéances de la première année.</p>}
        <details>
          <summary className="cursor-pointer">Échéancier de {name.toLowerCase()}</summary>
          <div className="max-h-64 overflow-auto">
            <table className="w-full whitespace-nowrap text-right text-xs [&_td]:p-1">
              <thead className="sticky top-0 bg-background"><tr>{["Date", "Capital", "Intérêts", "Assurance", "Total", "Solde"].map(label => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{result.schedule.map(line => <tr key={line.period}>
                <td>{line.dueDate.toISOString().slice(0, 10).split("-").reverse().join("/")}</td>
                <td>{euro(line.principalPayment)}</td><td>{euro(line.interestPayment)}</td>
                <td>{euro(line.insurancePayment)}</td><td>{euro(line.totalPayment)}</td><td>{euro(line.remainingBalance)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </>}
    </fieldset>
  );
}

export function DebtComparison() {
  const [project, setProject] = useState(example);
  const [a, setA] = useState(offerA);
  const [b, setB] = useState(offerB);
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-xl border bg-card p-4 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Comparer deux financements d’acquisition</summary>
      {open && <div className="mt-4 space-y-4">
        <p>Exemple fictif modifiable. Aucun enregistrement. Taux fixes, assurance sur le capital initial, hors frais et fiscalité. Montants jusqu’à 1 milliard, sans espaces, deux décimales au plus.</p>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {fields(project, { date: "Départ et valorisation", price: "Prix (€)", value: "Valeur estimée (€)", works: "Travaux initiaux (€)", income: "Revenu net annuel avant dette (€)", cash: "Trésorerie avant achat (€)" }, setProject)}
        </div>
        <p>Le différé reporte uniquement le capital. Les intérêts et l’assurance restent dus. Les deux prévisions partent du solde après apport, sans recettes ni autres flux. Elles se recouvrent et ne s’additionnent pas. Une échéance à la date de fin passe dans la période suivante. L’année 1 inclut les douze premières mensualités.</p>
        <div className="grid gap-3 lg:grid-cols-2">
          <OfferPanel name="Offre A" project={project} offer={a} set={setA} />
          <OfferPanel name="Offre B" project={project} offer={b} set={setB} />
        </div>
        <p>Apport initial = prix + travaux − capital emprunté. Un montant négatif indique un excédent. La couverture divise le revenu net par les remboursements des douze premiers mois, assurance comprise. Le revenu restant déduit ces remboursements, hors besoin initial. Ces ratios indicatifs dépendent des définitions du prêteur.</p>
        <button type="button" className="underline" onClick={() => { setProject(example); setA(offerA); setB(offerB); }}>Rétablir l’exemple</button>
      </div>}
    </details>
  );
}
