"use client";

import { useMemo, useState } from "react";
import { display } from "./schedule";
import { compareOptions, repairHistory } from "./recurrence";
import type { Work } from "./work-review";

const field = "mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm";
const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const euros = (cents: number) => currency.format(cents / 100);

function Comparison() {
  const [values, setValues] = useState({ quote: "", unit: "", quantity: "" });
  const result = compareOptions(values.quote, values.unit, values.quantity);
  const inputs = [
    ["quote", "Remplacement TTC (€)"], ["unit", "Une réparation TTC (€)"], ["quantity", "Réparations envisagées"],
  ] as const;
  return <div className="space-y-2 rounded-lg bg-muted p-3">
    <h3 className="font-semibold">Réparer ou remplacer sur les 12 prochains mois</h3>
    <p>Simulez les dépenses futures à coût constant. Les frais déjà engagés sont exclus.
      Vérifiez aussi la garantie, la durée de vie et le temps d’arrêt.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      {inputs.map(([key, label]) => <label key={key} className="min-w-0">{label}
        <input className={field} inputMode={key === "quantity" ? "numeric" : "decimal"} autoComplete="off"
          value={values[key]} onChange={event => setValues({ ...values, [key]: event.target.value })} />
      </label>)}
    </div>
    <div aria-live="polite">
      {result ? <>
        <p>Réparations · {euros(result.repairs)} au total. Remplacement · {euros(result.replacement)}.</p>
        <p className="font-semibold">{result.difference === 0 ? "Coûts identiques."
          : `${result.difference > 0 ? "Remplacer" : "Réparer"} coûterait ${euros(Math.abs(result.difference))} de moins.`}</p>
        <p>Le coût cumulé atteint ou dépasse le remplacement dès la réparation n° {result.threshold}.</p>
      </> : <p>Montants positifs, neuf chiffres maximum avant la virgule, deux après. Nombre entier de 1 à 999.</p>}
    </div>
    <button className="underline" type="button" onClick={() => setValues({ quote: "", unit: "", quantity: "" })}>
      Effacer les hypothèses</button>
  </div>;
}

type Props = { jobs: Work[]; today: string };

export function RecurrencePanel(props: Props) {
  const [opened, setOpened] = useState(false);
  return <details className="rounded-xl border bg-card p-4" onToggle={event => {
    if (event.currentTarget.open) setOpened(true);
  }}>
    <summary className="cursor-pointer font-semibold">Interventions répétées et remplacement</summary>
    {opened && <RecurrenceHistory {...props} />}
  </details>;
}

function RecurrenceHistory({ jobs, today }: Props) {
  const [period, setPeriod] = useState(365);
  const [threshold, setThreshold] = useState(30);
  const [mode, setMode] = useState("repeated");
  const [selected, setSelected] = useState("");
  const { history, unidentified } = useMemo(() => repairHistory(jobs, today, period, threshold),
    [jobs, today, period, threshold]);
  const matches = history.filter(g => mode === "all" || (mode === "close" ? g.close > 0 : g.dates.length > 1));
  const group = matches.find(g => g.key === selected) ?? matches[0];
  return <div className="mt-4 space-y-3 text-sm">
    <p>Réalisations avec le même intitulé dans le même lot ou sur tout l’immeuble. Vérifiez qu’il s’agit du même équipement.
      Un entretien prévu peut aussi se répéter. Les lignes du même jour comptent pour un seul passage.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label>Période, aujourd’hui inclus
        <select className={field} value={period} onChange={e => { setPeriod(Number(e.target.value)); setSelected(""); }}>
          {[90, 180, 365, 730].map(n => <option value={n} key={n}>{n} derniers jours</option>)}
        </select>
      </label>
      <label>Retour rapproché sous
        <select className={field} value={threshold} onChange={e => { setThreshold(Number(e.target.value)); setSelected(""); }}>
          {[7, 15, 30, 60, 90].map(n => <option value={n} key={n}>{n} jours maximum</option>)}
        </select>
      </label>
      <label>Historique à afficher
        <select className={field} value={mode} onChange={e => { setMode(e.target.value); setSelected(""); }}>
          <option value="repeated">Passages répétés</option>
          <option value="close">Retours rapprochés</option>
          <option value="all">Toutes les réalisations</option>
        </select>
      </label>
    </div>
    {unidentified > 0 && <p>Lignes écartées pour lot introuvable ou intitulé absent · {unidentified}</p>}
    {group ? <>
      <label className="block">Lot et intervention
        <select className={field} value={group.key} onChange={e => setSelected(e.target.value)}>
          {matches.map(g => <option key={g.key} value={g.key}>{g.lot} · {g.title} · {g.dates.length} passage(s)</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-3 font-medium">
        <span>{group.dates.length} jour(s) de passage</span>
        <span>{group.close} retour(s) rapproché(s)</span>
        <span>{group.total === null ? "Total indisponible" : `Coût connu TTC · ${euros(group.total)}`}</span>
      </div>
      {group.missing > 0 && <p>Montants absents ou invalides exclus · {group.missing}</p>}
      {group.rows.length > group.dates.length && <p>Plusieurs lignes le même jour. Tous les coûts connus sont additionnés, vérifiez les doublons.</p>}
      <ol className="max-h-72 divide-y overflow-y-auto">{group.rows.map((row, i) => {
        const previous = group.rows[i + 1]?.job.done;
        const gap = previous && previous !== row.job.done ? (Date.parse(row.job.done!) - Date.parse(previous)) / 86400000 : null;
        return <li key={row.job.id} className="flex flex-wrap gap-3 py-2">
          <time dateTime={row.job.done!}>{display(row.job.done)}</time>
          {row.job.provider && <span>{row.job.provider.name}</span>}
          <span>{row.amount === null ? "Montant inconnu" : euros(row.amount)}</span>
          {gap !== null && <span className={gap <= threshold ? "font-semibold" : ""}>
            {gap <= threshold ? "Retour rapproché" : "Intervalle"} · {gap} j</span>}
        </li>;
      })}</ol>
    </> : <p>Aucune réalisation pour cette sélection. Essayez une période plus longue ou toutes les réalisations.</p>}
    <Comparison key={group?.key ?? "empty"} />
    <p className="text-muted-foreground">Simulation temporaire. Changer de groupe ou recharger efface les hypothèses.</p>
  </div>;
}
