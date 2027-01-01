"use client";

import { useState, useRef } from "react";
import {
  appendVersion, compareDivision, occupationAt,
  type Scenario, type Scope, type Version,
} from "@/lib/division/model";
import { compareDates, firstYear, vacancyLimit } from "@/lib/division/comparison";
import { build, initial, type Draft, type DivisionProps, type DivisionResponse } from "@/lib/division/draft";

type Props = DivisionProps & {
  journal?: DivisionResponse;
  loadAction?: (society: string, building: string) => Promise<DivisionResponse>;
  saveAction?: (society: string, building: string, expected: number, draft: Draft) => Promise<DivisionResponse>;
};
const money = (cents: number) => (cents / 100).toLocaleString("fr-FR", {
  style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const percent = (n: number | null) => n === null ? "Valeur à préciser" :
  n.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 2 });
const shortDate = (key: string) => key.split("-").reverse().join("/");
const inputClass = "mt-1 block w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm text-foreground";
const buttonClass = "rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted";
const grid = "grid gap-3 sm:grid-cols-2 lg:grid-cols-4";

function evaluate(scope: Scope, draft: Draft) {
  try {
    const data = build(scope, draft);
    compareDivision(scope, data);
    return { data };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Hypothèses invalides." };
  }
}

function Results({ scope, data }: { scope: Scope; data: Scenario }) {
  const r = firstYear(scope, data);
  const [years,setYears] = useState(1);
  const threshold = vacancyLimit(scope,data,years);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {[
          ["Loyer annuel stabilisé", money(r.stabilized)],
          ["Loyers encaissés sur 12 mois", money(r.collected)],
          ["Écart de trésorerie · an 1", money(r.delta)],
        ].map(([label, amount]) => (
          <div className="rounded-xl border bg-muted/40 p-4" key={label}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <strong className="mt-1 block text-xl tabular-nums">{amount}</strong>
          </div>
        ))}
      </div>
      <p className="text-sm">
        {r.delta < 0 ? "Besoin supplémentaire" : "Gain de trésorerie"} de {money(Math.abs(r.delta))} sur un an.
        {" "}À régime stabilisé, écart annuel net de {money(r.net - r.keepNet)}.
      </p>
      <div className="space-y-1 rounded border p-3 text-sm">
        <label>Horizon de comparaison <select className="rounded border bg-background p-1" value={years} onChange={e=>setYears(Number(e.target.value))}>
          {[1,2,3,5,10,15,20].map(y=><option key={y} value={y}>{y} an{y>1?"s":""}</option>)}
        </select></label>
        <p>{years>1 && <>Écart cumulé avec le maintien · {money(threshold.initial)}. </>}Loyers et charges constants, travaux déduits une fois, sans actualisation.</p>
        <p>{threshold.delay === null ? "Aucun croisement sur cet horizon." : threshold.delay===0 ?
          "Le projet ne dépasse déjà pas le maintien." :
          "Le projet cesse de dépasser le maintien dès "+threshold.delay+" mois de vacance supplémentaires sur chaque bail. Écart au seuil · "+money(threshold.gap)}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-sm tabular-nums">
          <thead><tr><th className="py-2 text-left">Sur la même surface</th><th>Maintien</th><th>Projet</th></tr></thead>
          <tbody>
            {[
              ["Loyers annuels HT hors charges", money(data.currentRent), money(r.stabilized)],
              ["Revenu net stabilisé", money(r.keepNet), money(r.net)],
              ["Rendement net stabilisé", percent(r.yieldKeep), percent(r.yieldProject)],
              ["Trésorerie nette de l’an 1", money(r.keepNet), money(r.cash)],
            ].map(([title, keep, project]) => (
              <tr className="border-t" key={title}>
                <th scope="row" className="py-2 text-left font-normal">{title}</th>
                <td>{keep}</td><td>{project}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-1 text-sm">
        {r.rents.map(line => (
          <li key={line.ref}>
            <strong>{line.ref} · {line.cells.join(" + ")}</strong> · {money(line.annual)} par an
            {" "}({line.cells.length > 1 ? "loyer unique saisi" : "surface × tarif saisi"}).
            {" "}Vacance {line.vacancy} mois, franchise {line.free} mois. Entrée le {shortDate(line.occupiedFrom)},
            premier loyer le {shortDate(line.paidFrom)} · {money(line.yearOne)} sur 12 mois
          </li>
        ))}
      </ul>
      <p className="rounded-md bg-muted p-3 text-sm tabular-nums">
        Première année · {money(r.stabilized)} de loyers potentiels − {money(r.vacancy)} de vacance
        {" "}− {money(r.free)} de franchise = {money(r.collected)} encaissés sous hypothèse.
        {" "}Après {money(data.works)} de travaux et {money(data.expenses)} de charges, flux net de {money(r.cash)}.
      </p>
      <p className="text-xs text-muted-foreground">
        Depuis le {shortDate(data.start)}, loyers exigibles supposés encaissés. Travaux immédiats,
        charges annuelles propriétaire intégrales. Rendement sur valeur du bien, majorée des travaux
        pour le projet. Hors fiscalité, financement et indexation.
      </p>
    </div>
  );
}

const surface = (n: number) => (n / 100).toLocaleString("fr-FR") + " m²";

type QuotedVersion = Version & { draft: Pick<Draft, "base" | "rateA" | "rateB"> };

function DateComparison({ scope, history, from, to }: {
  scope: Scope; history: QuotedVersion[]; from: string; to: string;
}) {
  let dates: ReturnType<typeof compareDates>;
  try {
    dates = compareDates(scope, history, from, to);
  } catch (error) {
    return <p role="alert">{error instanceof Error ? error.message : "Dates à vérifier."}</p>;
  }
  type Snapshot = typeof dates[number];
  const rates = (d: Snapshot) => history.find(v => v.data.start === d.data.start)!.draft;
  const tariff = (rate: string) => rate.replace(".", ",") + " €/m²/an";
  const rows: [string, (d: Snapshot) => string][] = [
    ["Situation", d => d.version ? d.version.action + " depuis le " + shortDate(d.data.start) : "Maintien supposé"],
    ["Surface totale", d => surface(d.data.grossArea)],
    ["Communs exclus", d => surface(d.data.commonArea)],
    ["Surface privative", d => surface(d.available)],
    ["Cellules", d => d.version ? d.data.cells.map(c => c.id + " · " + surface(c.area)).join(" + ") : "Périmètre initial"],
    ["Surface vacante à la date", d => d.version ? surface(d.version.vacant) : "Inconnue"],
    ["Tarif de maintien saisi", d => tariff(rates(d).base)],
    ["Maintien annuel sur la surface privative", d => money(d.data.currentRent)],
    ["Maintien net de charges", d => money(d.keepNet)],
    ["Loyers annuels par bail", d => d.projection?.rents.map(line => {
      const source = line.cells.length > 1 ? "loyer unique saisi"
        : tariff(line.cells[0] === "B" ? rates(d).rateB : rates(d).rateA);
      return line.ref + " (" + line.cells.join(" + ") + ") · " + source + " · " + money(line.annual);
    }).join(" / ") ?? "Maintien saisi"],
    ["Loyer annuel stabilisé HT", d => money(d.projection?.stabilized ?? d.data.currentRent)],
    ["Loyer exigible annualisé à la date", d => d.version ? money(d.version.payingAnnual) : "Inconnu"],
    ["Vacance sur 12 mois", d => d.projection ? money(d.projection.vacancy) : "—"],
    ["Franchise sur 12 mois", d => d.projection ? money(d.projection.free) : "—"],
    ["Travaux immédiats", d => d.version ? money(d.data.works) : "—"],
    ["Charges annuelles", d => money(d.version ? d.data.expenses : d.data.currentExpenses)],
    ["Flux net sur 12 mois", d => money(d.projection?.cash ?? d.keepNet)],
    ["Écart avec le maintien net", d => money(d.projection?.delta ?? 0)],
  ];
  return (
    <div className="space-y-2 text-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-right tabular-nums">
          <caption className="pb-2 text-left font-semibold">Comparaison des deux dates</caption>
          <thead><tr><th scope="col" className="text-left">Hypothèses HT</th>
            {dates.map(d => <th key={d.day} scope="col">{shortDate(d.day)}</th>)}</tr></thead>
          <tbody>{rows.map(([label, render]) => (
            <tr key={label} className="border-t">
              <th scope="row" className="py-2 text-left font-normal">{label}</th>
              {dates.map(d => <td key={d.day} className="break-words pl-3">{render(d)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p>Les loyers proviennent des hypothèses saisies pour chaque étape. Avant la première étape,
        le maintien reprend son tarif et ses charges actuelles. Les flux couvrent les douze mois
        suivant chaque prise d’effet, même si une autre étape intervient entre-temps. Ne les additionnez pas.</p>
    </div>
  );
}

function Simulator({ scope, demo }: { scope: Props; demo: boolean }) {
  const [journal, setJournal] = useState(scope.journal);
  const [local, setLocal] = useState<QuotedVersion[]>([]);
  const entries = journal?.ok ? journal.entries : [];
  const temporary = demo || (!scope.journal && !scope.loadAction && !scope.saveAction);
  const history = temporary ? local : entries;
  const last = entries.at(-1);
  const [draft, setDraft] = useState(() => last?.draft ?? initial(scope, demo));
  const [asOf, setAsOf] = useState(last?.data.start ?? "");
  const [baseline, setBaseline] = useState<string | null>(null);
  const from = baseline ?? (history.length > 1 && history[0].data.start < asOf ? history[0].data.start : "");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const running = useRef(false);
  const preview = evaluate(scope, draft);
  const version = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) && asOf >= "1900-01-01" && asOf < "9900-01-01"
    ? occupationAt(scope, history, asOf) : null;
  const selected = entries.find(entry => entry.data.start === version?.data.start);
  function change(key: keyof Draft, value: string) {
    setDraft(old => ({ ...old, [key]: value }));
    setMessage("");
  }
  function field(key: keyof Draft, label: string, type = "number") {
    return (
      <label className="block min-w-0 text-sm font-medium">{label}
        <input type={type} className={inputClass} value={draft[key]}
          min={type === "number" ? 0 : undefined} step={type === "number" ? "any" : undefined}
          maxLength={type === "text" ? 120 : undefined}
          onChange={event => change(key, event.target.value)} />
      </label>
    );
  }
  async function synchronize(writing: boolean) {
    if (running.current || !scope.saveAction || !scope.loadAction) return;
    running.current = true;
    setPending(true);
    setMessage("");
    try {
      const result = writing
        ? await scope.saveAction(scope.society, scope.building, entries.length, draft)
        : await scope.loadAction(scope.society, scope.building);
      if (!result.ok) {
        if (!writing) {
          setJournal(result);
          setDraft(initial(scope, false));
          setAsOf("");
        }
        setNeedsRefresh(true);
        setMessage(result.message);
        return;
      }
      setJournal(result);
      setNeedsRefresh(false);
      setAsOf(result.entries.at(-1)?.data.start ?? "");
      setMessage(writing ? "Étape enregistrée dans la fiche." :
        "Historique actualisé. Votre saisie reste inchangée.");
    } catch {
      setNeedsRefresh(true);
      setMessage("Résultat inconnu. Actualisez l’historique avant de poursuivre.");
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  function record() {
    if (!preview.data || running.current) return;
    try {
      const next = appendVersion(scope, history, preview.data);
      if (temporary) {
        const { base, rateA, rateB } = draft;
        setLocal([...local, { ...next.at(-1)!, draft: { base, rateA, rateB } }]);
        setAsOf(preview.data.start);
        setMessage("Étape ajoutée à cette simulation uniquement.");
      } else if (journal?.ok && journal.writable && !needsRefresh) {
        void synchronize(true);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Étape non ajoutée.");
    }
  }
  const split = draft.mode === "split";
  const shared = draft.mode === "shared";
  return (
    <div className="space-y-5 border-t p-4 sm:p-5">
      <p className="text-sm text-muted-foreground">
        {demo ? "Atelier fictif de 1 200 m². " : "Vérifiez la surface et la valeur du périmètre étudié. "}
        Hypothèses manuelles sans modification des baux ni des lots. Cette division de gestion
        n’emporte aucune division juridique.{" "}
        {temporary ? "L’historique disparaît en quittant la fiche." :
          !journal ? "Calcul temporaire, sans enregistrement." :
          !journal.ok ? journal.message : !journal.writable ? "Historique en lecture seule." :
          "Historique partagé sur cette fiche. Chaque enregistrement ajoute une étape datée sans remplacer les précédentes. Saisissez des références non personnelles."}
      </p>
      {demo && <p className="text-sm">Valeur fictive de 1,5 M€ pour illustrer le calcul du rendement.</p>}
      <div className={grid}>
        {field("start", "Date d’effet", "date")}
        {field("gross", "Surface totale (m²)")}
        {field("common", "Parties communes (m²)")}
        {field("value", "Valeur du périmètre (€)")}
        {field("base", "Maintien (€/m²/an)")}
        {field("currentCosts", "Charges actuelles (€/an)")}
        {field("works", "Travaux (€)")}
        {field("costs", "Charges projet (€/an)")}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Configuration des baux">
        {[["split", "Deux baux distincts"], ["shared", "Un bail multi-lots"], ["joined", "Réunir les cellules"]].map(([mode, label]) => (
          <button key={mode} type="button" className={buttonClass + " aria-pressed:bg-primary aria-pressed:text-primary-foreground"}
            aria-pressed={draft.mode === mode} onClick={() => change("mode", mode)}>{label}</button>
        ))}
      </div>
      <div className={grid}>
        {draft.mode !== "joined" && field("areaA", "Cellule A (m²)")}
        {shared ? field("singleRent", "Loyer du bail A + B (€/an)") : field("rateA", "Loyer A (€/m²/an)")}
        {field("vacantA", shared ? "Vacance A + B (mois)" : "Vacance A (mois)")}
        {field("freeA", shared ? "Franchise A + B (mois)" : "Franchise A (mois)")}
        {draft.mode !== "joined" && (
          <div className="text-sm">Cellule B · solde privatif
            <strong className="mt-2 block">{preview.data ? preview.data.cells[1].area / 100 + " m²" : "—"}</strong>
          </div>
        )}
        {split && field("rateB", "Loyer B (€/m²/an)")}
        {split && field("vacantB", "Vacance B (mois)")}
        {split && field("freeB", "Franchise B (mois)")}
      </div>
      <details>
        <summary className="cursor-pointer text-sm font-medium">Références, accès, compteurs, quais et stationnement</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {field("refA", shared ? "Référence du bail commun" : "Référence A", "text")}
          {split && field("refB", "Référence B", "text")}
          {field("equipmentA", "Accès, compteur, quai et places A", "text")}
          {draft.mode !== "joined" && field("equipmentB", "Accès, compteur, quai et places B", "text")}
          {field("commonUse", "Usage des communs et clé de charges", "text")}
        </div>
      </details>
      <div aria-live="polite">
        {preview.data ? <Results scope={scope} data={preview.data} /> : <p>{preview.error}</p>}
      </div>
      <p className="rounded-md bg-muted p-3 text-sm">À vérifier avant décision · faisabilité réglementaire,
        autorisations, départ du preneur, devis, date de livraison, vacance et franchises.</p>
      <div className="flex flex-wrap items-center gap-3">
        {(temporary || (journal?.ok && journal.writable && scope.saveAction)) && (
          <button type="button" className={buttonClass + " disabled:opacity-50"}
            disabled={!preview.data || pending || needsRefresh || (!temporary && entries.length >= 100)}
            onClick={record}>{temporary ? "Ajouter à l’historique" : "Enregistrer cette étape"}</button>
        )}
        {scope.loadAction && (
          <button type="button" className={buttonClass} disabled={pending}
            onClick={() => void synchronize(false)}>Actualiser l’historique</button>
        )}
        {entries.length >= 100 && <span>Limite de 100 étapes atteinte.</span>}
        {needsRefresh && <span>Actualisez l’historique avant tout nouvel ajout.</span>}
        <span role="status" className="text-sm">{message}</span>
      </div>
      {history.length > 0 && !needsRefresh && (
        <div className="space-y-3 border-t pt-4">
          <h3 className="font-semibold">Historique de la simulation</h3>
          <div className="flex flex-wrap gap-2">
            {history.map(v => (
              <button type="button" key={v.data.start} className={buttonClass}
                onClick={() => setAsOf(v.data.start)}>{v.action} · {shortDate(v.data.start)}</button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">Comparer depuis le
              <input type="date" className={inputClass} value={from}
                onChange={e => setBaseline(e.target.value)} />
            </label>
            <label className="block text-sm">Situation au
              <input type="date" className={inputClass} value={asOf} onChange={e => setAsOf(e.target.value)} />
            </label>
          </div>
          {from && (
            <DateComparison scope={scope} history={history} from={from} to={asOf} />
          )}
          {version ? (
            <div className="space-y-3 rounded-lg border p-3">
              <strong>{version.action} du {shortDate(version.data.start)}</strong>
              {selected && (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span>Version {selected.revision} · {selected.mine ? "vous" : "autre gestionnaire"} ·{" "}
                    {new Date(selected.at).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })} (Paris)</span>
                  <button type="button" className={buttonClass} disabled={pending} onClick={() => {
                    setDraft(selected.draft);
                    setMessage("Hypothèses reprises. Choisissez une date postérieure à la dernière étape pour en ajouter une.");
                  }}>Reprendre ces hypothèses</button>
                </div>
              )}
              {version.data.cells.map(c => <p key={c.id}>{c.id} · {c.area / 100} m² · {c.equipment || "Équipements à préciser"}</p>)}
              <p>Communs · {version.data.commonArea / 100} m² · {version.data.commonUse || "Usage à préciser"}</p>
              <p className="rounded-md bg-muted p-3 text-sm">
                Au {shortDate(asOf)} · {version.occupied / 100} m² occupés, {version.vacant / 100} m² vacants.
                {" "}Loyers exigibles annualisés · {money(version.payingAnnual)}.
              </p>
              <p className="text-sm font-medium">Projection initiale de cette étape sur douze mois</p>
              <Results scope={scope} data={version.data} />
            </div>
          ) : <p>Aucune étape à cette date.</p>}
        </div>
      )}
    </div>
  );
}

export function DivisionPilot(props: Props) {
  return (
    <details className="rounded-xl border bg-card text-card-foreground shadow-sm">
      <summary className="cursor-pointer p-5 font-semibold">Simuler une division</summary>
      <Simulator scope={props} demo={false} key={JSON.stringify([props.society, props.building])} />
    </details>
  );
}

export function DivisionDemo() {
  return (
    <section className="rounded-xl border bg-card text-card-foreground">
      <h2 className="p-5 text-lg font-semibold">Maintenir le bail ou diviser l’atelier ?</h2>
      <Simulator scope={{ society: "demo", building: "atelier", today: "2027-01-01" }} demo />
    </section>
  );
}
