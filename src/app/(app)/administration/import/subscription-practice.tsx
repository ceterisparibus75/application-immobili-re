"use client";

import { useReducer, useState } from "react";
import { Button } from "@/components/ui/button";

type Offer = { plan: { name: string; price: number }; reasons: string[] };
type Stage = "choice" | "review" | "refused" | "active" | "late" | "cancel" | "ending" | "ended";
type RenewalResult = "paid" | "failed" | "recovered";
type Entry = {
  period: number;
  text: string;
  category: "offer" | "renewal" | "incident" | "resolved" | "end";
  plan: string;
  renewal?: { result: RenewalResult; cents: number };
};
type State = { stage: Stage; current: number | null; target: number; month: number; events: Entry[] };
type Action =
  | { type: "choose"; index: number }
  | { type: "review" | "accept" | "refuse" | "back" | "renew" | "miss" | "missAgain" | "retry" | "cancel" | "schedule" | "undo" | "finish" | "reset" };

function initial(offers: Offer[]): State {
  return { stage: "choice", current: null, target: offers.findIndex(o => !o.reasons.length), month: 1, events: [] };
}

function transition(offers: Offer[], state: State, action: Action): State {
  const { stage, current, target, month } = state;
  const eligible = (i: number) => offers[i]?.reasons.length === 0;
  const name = offers[target]?.plan.name;
  const record = (stage: Stage, text: string, category: Entry["category"], period = month,
    result?: RenewalResult): State => ({
    ...state, stage, month: period, events: [...state.events, {
      period, text, category, plan: name,
      renewal: result ? { result, cents: Math.round(offers[target].plan.price * 100) } : undefined,
    }],
  });
  const editable = stage === "choice" || stage === "active";
  switch (action.type) {
    case "choose":
      return editable && eligible(action.index) ? { ...state, target: action.index } : state;
    case "review":
      return editable && target !== current && eligible(target) ? { ...state, stage: "review" } : state;
    case "refuse":
      return stage === "review" ? record("refused", `Refus simulé pour ${name}`, "incident") : state;
    case "accept":
      if ((stage !== "review" && stage !== "refused") || !eligible(target) || current === target) return state;
      return { ...record("active", current === null ? `Début avec ${name}` : `Changement vers ${name}`, "offer"), current: target };
    case "back":
      if (stage !== "review" && stage !== "refused" && stage !== "cancel") return state;
      return { ...state, stage: current === null ? "choice" : "active", target: current ?? target };
    case "renew":
    case "miss":
      if (stage !== "active" || current === null) return state;
      return { ...record(action.type === "miss" ? "late" : "active",
        action.type === "miss" ? "Échéance refusée" : "Renouvellement réussi", action.type === "miss" ? "incident" : "renewal", month + 1, action.type === "miss" ? "failed" : "paid"), target: current };
    case "missAgain":
      return stage === "late" ? record("late", "Nouvel échec sur la même échéance", "incident", month, "failed") : state;
    case "retry":
      return stage === "late" ? record("active", "Échéance régularisée", "resolved", month, "recovered") : state;
    case "cancel":
      return stage === "active" && current !== null ? { ...state, stage: "cancel", target: current } : state;
    case "schedule":
      return stage === "cancel" ? record("ending", "Fin programmée", "end") : state;
    case "undo":
      return stage === "ending" ? record("active", "Fin retirée", "end") : state;
    case "finish":
      return stage === "ending" ? { ...record("ended", "Fin de période atteinte", "end"), current: null } : state;
    case "reset":
      return initial(offers);
  }
}

const button = "h-auto min-h-11 max-w-full whitespace-normal";
const statuses: Record<Stage, string> = {
  choice: "Aucune formule active", review: "Choix à confirmer", refused: "Tentative refusée",
  active: "Abonnement fictif actif", late: "Échéance à régulariser", cancel: "Fin à confirmer",
  ending: "Fin programmée pour la fin du mois", ended: "Abonnement fictif terminé",
};

export function SubscriptionPractice({ offers }: { offers: Offer[] }) {
  const [comparisonKey, restartComparison] = useReducer((key: number) => key + 1, 0);
  const [state, dispatch] = useReducer((s: State, a: Action) => transition(offers, s, a), offers, initial);
  const { stage, current, target, events } = state;
  const selected = offers[target]?.plan;
  const active = current === null ? null : offers[current].plan;
  if (!selected) return null;
  const delta = selected.price - (active?.price ?? 0);
  const control = (type: Exclude<Action["type"], "choose">, label: string) => (
    <Button type="button" className={button} variant="outline" onClick={() => {
      if (type === "reset") restartComparison();
      dispatch({ type });
    }}>{label}</Button>
  );
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3 font-medium">Essayer un abonnement fictif</summary>
      <div className="space-y-3">
        <p>Exercice local sans compte ni débit. Les étapes sont illustratives, sans effet sur vos accès.
          Modifier les utilisateurs, la société active ou l’exercice efface ce parcours.</p>
        <div role="status" aria-atomic="true" className="rounded-md bg-muted p-3">
          <p>Période fictive · mois {state.month}</p>
          <p>{statuses[stage]}</p>
          {active && <p>Formule en cours · {active.name} à {active.price} € HT/mois</p>}
        </div>
        {(stage === "choice" || stage === "active") && (
          <>
            <label className="block">Formule à essayer
              <select className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-base"
                value={target} onChange={event => dispatch({ type: "choose", index: Number(event.target.value) })}>
                {offers.map(({ plan, reasons }, index) => (
                  <option key={plan.name} value={index} disabled={reasons.length > 0}>{plan.name} ({plan.price} €)</option>
                ))}
              </select>
            </label>
            {offers.filter(o => o.reasons.length).map(o => (
              <p key={o.plan.name}>Indisponible pour {o.plan.name} — {o.reasons.join(" · ")}</p>
            ))}
            <ComparePractice key={comparisonKey} offers={offers} current={current} target={target}
              choose={index => dispatch({ type: "choose", index })} />
            {current !== target && (
              <>
                {active && <p>Variation mensuelle · {delta > 0 ? "+" : ""}{delta} € HT, hors prorata.</p>}
                {control("review", "Examiner le choix")}
              </>
            )}
          </>
        )}
        {(stage === "review" || stage === "refused") && (
          <div className="space-y-2">
            <p>Choix proposé · {selected.name} à {selected.price} € HT/mois</p>
            {stage === "refused" && <p>Le refus simulé laisse la situation précédente inchangée.</p>}
            <div className="flex flex-wrap gap-2">
              {control("back", "Abandonner ce choix")}
              {stage === "review" && control("refuse", "Simuler un refus")}
              {control("accept", stage === "review" ? "Simuler un accord" : "Réessayer avec succès")}
            </div>
          </div>
        )}
        {stage === "active" && current === target && (
          <div className="flex flex-wrap gap-2">
            {control("renew", "Simuler le mois suivant")}
            {control("miss", "Simuler une échéance refusée")}
            {control("cancel", "Préparer la fin fictive")}
          </div>
        )}
        {stage === "late" && active && (
          <div className="space-y-2">
            <p aria-live="polite">Une seule échéance à régulariser · {euro.format(active.price)} HT.
              Tentatives refusées sur cette échéance · {events.filter(entry =>
                entry.period === state.month && entry.category === "incident").length}</p>
            <div className="flex flex-wrap gap-2">
              {control("missAgain", "Simuler un nouvel échec")}
              {control("retry", "Simuler la régularisation")}
            </div>
          </div>
        )}
        {stage === "cancel" && (
          <div className="flex flex-wrap gap-2">
            {control("back", "Conserver la formule")}
            {control("schedule", "Confirmer la fin fictive")}
          </div>
        )}
        {stage === "ending" && (
          <div className="flex flex-wrap gap-2">
            {control("undo", "Retirer la fin programmée")}
            {control("finish", "Simuler la fin de période")}
          </div>
        )}
        {events.some(entry => entry.renewal) && <Renewals events={events} />}
        {events.length > 0 && <PracticeHistory events={events} />}
        {control("reset", "Recommencer le parcours")}
      </div>
    </details>
  );
}

const euro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

function ComparePractice({ offers, current, target, choose }: {
  offers: Offer[];
  current: number | null;
  target: number;
  choose: (index: number) => void;
}) {
  const [months, setMonths] = useState(12);
  const [budget, setBudget] = useState("");
  const [within, setWithin] = useState(false);
  const valid = /^\d{1,7}([,.]\d{1,2})?$/.test(budget);
  const limit = valid ? Math.round(Number(budget.replace(",", ".")) * 100) : null;
  const money = (cents: number) => euro.format(cents / 100);
  const cost = (index: number) => Math.round(offers[index].plan.price * 100) * months;
  const options = offers.map(({ plan, reasons }, index) => ({ index, plan, reasons, total: cost(index) }))
    .filter(option => !option.reasons.length)
    .sort((a, b) => a.total - b.total);
  const shown = options.filter(o => !within || limit === null || o.total <= limit);
  const field = "block w-full min-h-11 rounded-md border bg-background p-2 text-base";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3">Comparer les formules compatibles</summary>
      <div className="space-y-3">
        <p>Estimation HT à tarif constant sur des mois entiers, sans prorata. Le plafond porte sur toute la durée.</p>
        <label className="block">Durée de comparaison
          <select className={field} value={months} onChange={event => setMonths(Number(event.target.value))}>
            {[1, 3, 6, 12, 24].map(n => <option value={n} key={n}>{n} mois</option>)}
          </select>
        </label>
        <label className="block">Plafond total HT en euros (facultatif)
          <input className={field} inputMode="decimal" value={budget} aria-invalid={!!budget && !valid}
            onChange={event => { setBudget(event.target.value); setWithin(false); }} />
        </label>
        {budget && !valid && <p role="alert">Entrez un montant positif ou nul avec au maximum sept chiffres avant la virgule et deux après.</p>}
        {limit !== null && <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={within} onChange={event => setWithin(event.target.checked)} />
          Masquer les dépassements
        </label>}
        <p aria-live="polite">{shown.length ? `Formules affichées · ${shown.length} sur ${options.length}`
          : `Aucune formule dans ce budget. Minimum pour ${months} mois · ${money(options[0].total)} HT.`}
          {!shown.some(o => o.index === target) && " Le filtre masque le choix en cours sans le modifier."}
        </p>
        {shown.map(({ index, plan, total }) => {
          const difference = current === null ? null : total - cost(current);
          return (
            <div key={plan.name} className="space-y-1 rounded-md bg-muted p-3">
              <p className="font-medium">{plan.name} · {money(total)} HT sur {months} mois</p>
              {limit !== null && <p>{total === limit ? "Plafond atteint" :
                total < limit ? `Marge · ${money(limit - total)}` : `Dépassement · ${money(total - limit)}`}</p>}
              {difference !== null && index !== current && <p>{difference === 0 ? "Même coût que la formule active" :
                `${difference < 0 ? "Économie" : "Surcoût"} face à la formule active · ${money(Math.abs(difference))} HT`}</p>}
              {index === target ? <p>Choix en cours</p> :
                <Button className={button} type="button" variant="outline" onClick={event => {
                  event.currentTarget.closest("details")?.querySelector("summary")?.focus();
                  choose(index);
                }}>
                  Sélectionner {plan.name}
                </Button>}
            </div>
          );
        })}
        <Button type="button" className={button} variant="outline"
          onClick={() => { setBudget(""); setWithin(false); setMonths(12); }}>Réinitialiser la comparaison</Button>
      </div>
    </details>
  );
}

const categories: Record<Entry["category"], string> = {
  offer: "Adhésions et changements", renewal: "Renouvellements réussis",
  incident: "Refus", resolved: "Régularisations", end: "Fin de formule",
};

function PracticeHistory({ events }: { events: Entry[] }) {
  const [month, setMonth] = useState("");
  const [kind, setKind] = useState("");
  const [plan, setPlan] = useState("");
  const [recent, setRecent] = useState(false);
  const field = "block w-full min-h-11 rounded-md border bg-background p-2 text-base";
  const visible = events.filter(entry => (!month || String(entry.period) === month) &&
    (!kind || entry.category === kind) && (!plan || entry.plan === plan));
  if (recent) visible.reverse();
  const failed = visible.filter(entry => entry.category === "incident").length;
  return (
    <details>
      <summary className="cursor-pointer py-3">Historique fictif ({events.length})</summary>
      <div className="space-y-2">
        <label className="block">Mois de l’historique
          <select className={field} value={month} onChange={event => setMonth(event.target.value)}>
            <option value="">Tous les mois</option>
            {Array.from(new Set(events.map(entry => entry.period)), n => <option key={n} value={n}>Mois {n}</option>)}
          </select>
        </label>
        <label className="block">Événements à afficher
          <select className={field} value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">Tous les événements</option>
            {Object.entries(categories).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
        <label className="block">Formule concernée
          <select className={field} value={plan} onChange={event => setPlan(event.target.value)}>
            <option value="">Toutes les formules</option>
            {Array.from(new Set(events.map(entry => entry.plan)), name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={recent} onChange={event => setRecent(event.target.checked)} />
          Plus récents en premier
        </label>
        <p aria-live="polite">{visible.length
          ? `Événements affichés · ${visible.length} sur ${events.length}. Refus dans la sélection · ${failed}.`
          : "Aucun événement pour ces filtres. Le parcours est conservé."}</p>
        <Button type="button" className={button} variant="outline" onClick={() => {
          setMonth(""); setKind(""); setPlan(""); setRecent(false);
        }}>Réinitialiser la vue de l’historique</Button>
        <ol className="list-decimal space-y-1 pl-5">
          {visible.map((entry, i) => <li key={i}>Mois {entry.period} · {entry.text}</li>)}
        </ol>
      </div>
    </details>
  );
}

type Renewal = { month: number; plan: string; cents: number; failures: number; result: RenewalResult };

function Renewals({ events }: { events: Entry[] }) {
  const [filter, setFilter] = useState("");
  const [plan, setPlan] = useState("");
  // Une échéance par mois. Le premier essai fixe le tarif, les suivants mettent à jour son état.
  const periods = new Map<number, Renewal>();
  for (const event of events) {
    if (!event.renewal) continue;
    const { result, cents } = event.renewal;
    const row = periods.get(event.period) ?? {
      month: event.period, plan: event.plan, cents, failures: 0, result,
    };
    if (result === "failed") row.failures++;
    row.result = result;
    periods.set(event.period, row);
  }
  const all = Array.from(periods.values());
  const visible = all.filter(row => (!plan || row.plan === plan) &&
    (!filter || (filter === "incident" ? row.failures > 0 : row.result === filter)));
  const sum = (rows: Renewal[]) => rows.reduce((total, row) => total + row.cents, 0);
  const money = (value: number) => euro.format(value / 100);
  const paid = sum(visible.filter(row => row.result !== "failed"));
  const recovered = sum(visible.filter(row => row.result === "recovered"));
  const pending = sum(visible) - paid;
  const labels = { paid: "Réussi au premier essai", failed: "En attente", recovered: "Régularisé" };
  const field = "mt-1 block w-full min-h-11 rounded-md border bg-background p-2 text-base";
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer py-3 font-medium">Vérifier les renouvellements fictifs</summary>
      <div className="space-y-2">
        <p>Montants HT à partir du deuxième mois. L’adhésion, les changements de formule et les proratas sont exclus.
          Chaque mois conserve le tarif de son premier essai de renouvellement.</p>
        <p>Sur tout le parcours · {all.length} renouvellement{all.length > 1 ? "s" : ""} pour {money(sum(all))}</p>
        <label className="block">État du renouvellement
          <select className={field} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="">Tous les résultats</option>
            <option value="paid">Dès le premier essai</option>
            <option value="failed">Encore en attente</option>
            <option value="recovered">Après régularisation</option>
            <option value="incident">Au moins un refus</option>
          </select>
        </label>
        <label className="block">Tarif à l’échéance
          <select className={field} value={plan} onChange={event => setPlan(event.target.value)}>
            <option value="">Tous les tarifs</option>
            {Array.from(new Set(all.map(row => row.plan)), name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <div className="rounded-md bg-muted p-3" aria-live="polite">
          {visible.length ? <>
            <p>Échéances sélectionnées · {visible.length} sur {all.length}</p>
            <p>Réglé dans la simulation · {money(paid)}</p>
            <p>Dont régularisé · {money(recovered)}</p>
            <p>Reste à régulariser · {money(pending)}</p>
            <p>Essais refusés · {visible.reduce((n, row) => n + row.failures, 0)}</p>
          </> : <p>Aucun renouvellement pour cette sélection.</p>}
        </div>
        <Button type="button" className={button} variant="outline" onClick={() => {
          setFilter(""); setPlan("");
        }}>Afficher tous les renouvellements</Button>
        {visible.slice().reverse().map(row => (
          <div className="border-t py-2" key={row.month}>
            <strong>Échéance du mois {row.month} · {row.plan}</strong>
            <p>{money(row.cents)} · {labels[row.result]} · Refus ({row.failures})</p>
          </div>
        ))}
      </div>
    </details>
  );
}
