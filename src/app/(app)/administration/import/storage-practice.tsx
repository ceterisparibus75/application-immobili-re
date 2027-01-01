"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

// Hypothèses pédagogiques en Mo décimaux. Aucune lecture des fichiers ou des quotas.
const ceiling = 2000;
const companies = ["Atlas", "Delta", "Orme"];
const initial = { used: 1000, files: 10, size: 5, monthly: 10, reserve: 0 };
type Scenario = typeof initial;
const fields: { key: keyof Scenario; label: string; choices: number[] }[] = [
  { key: "used", label: "Espace déjà utilisé en Mo", choices: [0, 500, 1000, 1500, 1800, 1900, 1950, 1990, 2000] },
  { key: "files", label: "Fichiers à ajouter", choices: [0, 1, 5, 10, 20, 50, 100] },
  { key: "size", label: "Taille moyenne en Mo", choices: [1, 2, 5, 10, 20, 50, 100] },
  { key: "reserve", label: "Réserve pour versions en %", choices: [0, 10, 20, 30, 50] },
  { key: "monthly", label: "Nouveaux fichiers par mois", choices: [0, 1, 5, 10, 20, 50, 100] },
];

// Dixièmes de Mo, pour éviter les arrondis aux seuils.
function unitTenths(size: number, reserve: number) {
  return size * (10 + reserve / 10);
}

export function storageEstimate({ used, files, size, monthly, reserve }: Scenario) {
  const unit = unitTenths(size, reserve);
  const batch = files * unit;
  const left = (ceiling - used) * 10 - batch;
  const afterYear = left - 12 * monthly * unit;
  return {
    batch: batch / 10,
    margin: (batch - files * size * 10) / 10,
    remaining: left / 10,
    capacity: Math.floor((ceiling - used) * 10 / unit),
    sustainable: Math.max(0, Math.floor(left / (12 * unit))),
    afterYear: afterYear / 10,
    overflow: left < 0 ? 0 : afterYear < 0 ? Math.floor(left / (monthly * unit)) + 1 : null,
  };
}

const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const volume = (value: number) => format.format(Math.abs(value)) + " Mo";

const countFiles = (n: number) => n + (n === 1 ? " fichier" : " fichiers");

const defaultTarget = { months: 12, buffer: 100 };
type Target = typeof defaultTarget;

export function storageTarget(scenario: Scenario, { months, buffer }: Target) {
  const { used, files, monthly, size, reserve } = scenario;
  const unit = unitTenths(size, reserve);
  const available = (ceiling - used - buffer) * 10;
  const left = available - files * unit;
  const recurring = monthly * unit;
  const end = left - months * recurring;
  const firstBreach = left < 0 ? 0 : end < 0 ? Math.floor(left / recurring) + 1 : null;
  return {
    firstBreach,
    end: end / 10,
    recurring: recurring / 10,
    versions: (files + months * monthly) * (unit - size * 10) / 10,
    maxMonthly: left < 0 ? null : Math.floor(left / (months * unit)),
    maxInitial: available < months * recurring ? null : Math.floor((available - months * recurring) / unit),
  };
}

export function StoragePractice() {
  const [selected, setSelected] = useState(0);
  const [scenarios, setScenarios] = useState(() => companies.map(() => initial));
  const [targets, setTargets] = useState(() => companies.map(() => defaultTarget));
  const [undo, setUndo] = useState<(Scenario | null)[]>(() => companies.map(() => null));
  const scenario = scenarios[selected];
  const target = targets[selected];
  const projection = storageTarget(scenario, target);
  const remember = (value: Scenario | null) => setUndo(previous =>
    previous.map((entry, i) => i === selected ? value : entry));
  const setTarget = (value: Target) => {
    remember(null);
    setTargets(previous => previous.map((entry, i) => i === selected ? value : entry));
  };
  const estimates = scenarios.map(storageEstimate);
  const result = estimates[selected];
  const update = (value: Scenario, reversible = false) => {
    remember(reversible ? scenario : null);
    setScenarios(previous => previous.map((entry, index) => index === selected ? value : entry));
  };
  const { maxMonthly, maxInitial } = projection;
  const action = "h-auto min-h-11 max-w-full whitespace-normal";
  const field = "mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base";
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer py-3 font-semibold">Simuler le stockage des documents</summary>
      <div className="space-y-3">
        <p>Exercice fictif · 2 Go (2 000 Mo) par société. Les espaces ne se cumulent pas.
          Aucun fichier lu ou déposé. Les choix sont perdus au rechargement.</p>
        <label className="block">Société du scénario
          <select className={field} value={selected} onChange={event => setSelected(Number(event.target.value))}>
            {companies.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map(({ key, label, choices }) => (
            <label key={key} className="min-w-0">{label}
              <select className={field} value={scenario[key]}
                onChange={event => update({ ...scenario, [key]: Number(event.target.value) })}>
                {(choices.includes(scenario[key]) ? choices : [...choices, scenario[key]].sort((a, b) => a - b)).map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
          ))}
        </div>
        <p>La marge couvre les versions des nouveaux fichiers, y compris les ajouts mensuels.
          Le calcul suppose une taille constante et aucune suppression.</p>
        <div role="status" className="space-y-2 rounded-md bg-muted p-3">
          <p>Ajout initial · {volume(result.batch)}, dont {volume(result.margin)} pour les versions.</p>
          <p>Capacité avant ajout · {countFiles(result.capacity)} de cette taille, marge incluse.</p>
          <p className="font-medium">{result.remaining < 0 ? "Dépassement immédiat" : "Espace libre après ajout"} · {volume(result.remaining)}</p>
          {result.remaining >= 0 && (
            <>
              <p>{result.overflow === null ? "Aucun dépassement sur douze mois." : `Premier dépassement au mois ${result.overflow}.`}</p>
              <p>{result.afterYear < 0 ? "Manque à douze mois" : "Disponible à douze mois"} · {volume(result.afterYear)}</p>
              <p>Rythme maximal sur un an · {countFiles(result.sustainable)} par mois.</p>
            </>
          )}
        </div>
        {result.remaining < 0 && <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal"
          onClick={() => update({ ...scenario, files: result.capacity }, true)}>
          Limiter à {countFiles(result.capacity)}
        </Button>}
        <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal"
          onClick={() => { update(initial); setTarget(defaultTarget); }}>Réinitialiser {companies[selected]}</Button>
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer py-3 font-medium">Préserver de l’espace libre</summary>
          <div className="space-y-3">
            <p>Objectif pour {companies[selected]}. Cet espace doit rester libre après les ajouts et leurs versions.</p>
            <label className="block">Durée de stockage simulée
              <select className={field} value={target.months}
                onChange={event => setTarget({ ...target, months: Number(event.target.value) })}>
                {[1, 3, 6, 12, 18, 24].map(n => <option key={n} value={n}>{n} mois</option>)}
              </select>
            </label>
            <label className="block">Espace à garder libre en Mo
              <select className={field} value={target.buffer}
                onChange={event => setTarget({ ...target, buffer: Number(event.target.value) })}>
                {[0, 50, 100, 200, 500].map(n => <option key={n}>{n}</option>)}
              </select>
            </label>
            <div className="space-y-1 rounded-md bg-muted p-3" aria-live="polite">
              <p>Ajouts mensuels avec versions · {volume(projection.recurring)}</p>
              <p>Versions sur toute la période, ajout initial inclus · {volume(projection.versions)}</p>
              <p>{projection.firstBreach === null ? "Objectif respecté sur toute la période." :
                projection.firstBreach === 0 ? "Objectif non atteint dès le départ." :
                `Premier mois sous la marge souhaitée · mois ${projection.firstBreach}`}</p>
              <p>{projection.end < 0 ? "Manque pour atteindre l’objectif" : "Libre en plus de l’objectif"} · {volume(projection.end)}</p>
            </div>
            {projection.end < 0 && (
              <div className="flex flex-col items-start gap-2">
                {maxMonthly !== null && <Button type="button" className={action} variant="outline"
                  onClick={() => update({ ...scenario, monthly: maxMonthly }, true)}>
                  Ramener les ajouts à {countFiles(maxMonthly)} par mois
                </Button>}
                {maxInitial !== null && <Button type="button" className={action} variant="outline"
                  onClick={() => update({ ...scenario, files: maxInitial }, true)}>
                  Réduire le lot initial à {countFiles(maxInitial)}
                </Button>}
                {maxInitial === null && maxMonthly === null && <p>{scenario.used + target.buffer > ceiling
                  ? "L’espace déjà utilisé empêche de garder cette marge, même sans ajout."
                  : "Réduisez à la fois le lot initial et les ajouts mensuels pour conserver cette marge."}</p>}
              </div>
            )}
          </div>
        </details>
        {undo[selected] && <Button type="button" variant="outline" className={action}
          onClick={() => update(undo[selected] ?? scenario)}>Annuler le dernier ajustement · {companies[selected]}</Button>}
        <StorageCalendar key={selected} scenario={scenario} target={target} />
        <h3 className="font-medium">Comparaison des sociétés fictives</h3>
        {estimates.map((item, index) => (
          <p key={companies[index]}>Stockage {companies[index]} · {item.overflow === 0 ? "ajout trop volumineux" :
            item.overflow === null ? "capacité suffisante sur un an" : `dépassement au mois ${item.overflow}`}</p>
        ))}
      </div>
    </details>
  );
}

export function storageCalendar(scenario: Scenario, target: Target) {
  const unit = unitTenths(scenario.size, scenario.reserve);
  return Array.from({ length: target.months + 1 }, (_, month) => {
    const files = scenario.files + month * scenario.monthly;
    const versions = files * (unit - scenario.size * 10);
    const used = scenario.used * 10 + files * unit;
    const remaining = ceiling * 10 - used;
    const margin = remaining - target.buffer * 10;
    return {
      month, files, versions: versions / 10, used: used / 10, remaining: remaining / 10,
      margin: margin / 10, capacity: Math.max(0, Math.floor(margin / unit)),
    };
  });
}

function StorageCalendar({ scenario, target }: { scenario: Scenario; target: Target }) {
  const [selected, setSelected] = useState(0);
  const [alertsOnly, setAlertsOnly] = useState(false);
  const rows = storageCalendar(scenario, target);
  const alerts = rows.filter(row => row.margin < 0);
  const overflow = rows.find(row => row.remaining < 0);
  const visible = alertsOnly ? alerts : rows;
  const current = visible.find(row => row.month === selected) ??
    (selected > target.months ? visible.at(-1) : visible[0]);
  const position = current ? visible.indexOf(current) : -1;
  const control = "min-h-11 h-auto max-w-full whitespace-normal";
  const label = (month: number) => month ? "Mois " + month : "Ajout initial";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3 font-medium">Examiner le stockage mois par mois</summary>
      <div className="space-y-2">
        <p>Durée · {target.months} mois. Espace à préserver · {volume(target.buffer)}. Modifiez ces valeurs dans « Préserver de l’espace libre ».</p>
        <p>{alerts.length ? "Première perte de marge · " + label(alerts[0].month) : "La marge est respectée sur toute la période."}</p>
        <p>{overflow ? "Premier dépassement de capacité · " + label(overflow.month) : "Aucun dépassement de capacité sur la période."}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" className={control} variant="outline" aria-pressed={alertsOnly}
            onClick={() => { setSelected(0); setAlertsOnly(!alertsOnly); }}>
            {alertsOnly ? "Voir toute la période" : "Limiter aux pertes de marge"}
          </Button>
          {overflow && <Button type="button" className={control} variant="outline"
            onClick={() => setSelected(overflow.month)}>Voir le premier dépassement</Button>}
        </div>
        {current ? <>
          <label className="block">Point de contrôle
            <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
              value={current.month} onChange={event => setSelected(Number(event.target.value))}>
              {visible.map(row => <option key={row.month} value={row.month}>{label(row.month)}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={control} variant="outline" disabled={position === 0}
              onClick={() => setSelected(visible[position - 1].month)}>Point précédent</Button>
            <Button type="button" className={control} variant="outline" disabled={position === visible.length - 1}
              onClick={() => setSelected(visible[position + 1].month)}>Point suivant</Button>
          </div>
          <div aria-live="polite" aria-atomic="true" className="space-y-1 rounded-md bg-muted p-3">
            <p className="font-medium">{label(current.month)} · {current.remaining < 0 ? "Capacité dépassée" :
              current.remaining === 0 ? "Capacité atteinte" : current.margin < 0 ? "Marge insuffisante" :
                current.margin === 0 ? "Marge atteinte exactement" : "Marge préservée"}</p>
            <p>Ajouts cumulés · {countFiles(current.files)}</p>
            <p>Versions cumulées · {volume(current.versions)}</p>
            <p>Volume total prévu · {volume(current.used)}</p>
            <p>{current.remaining < 0 ? "Au-delà de la capacité" : "Espace encore libre"} · {volume(current.remaining)}</p>
            {current.margin < 0 ? <p>Pour retrouver la marge · {volume(current.margin)}</p> :
              <p>Encore possibles à cette date · {countFiles(current.capacity)} de même taille, marge préservée.</p>}
          </div>
        </> : <p role="status">Aucune perte de marge. Affichez toute la période pour examiner les mois.</p>}
      </div>
    </details>
  );
}
