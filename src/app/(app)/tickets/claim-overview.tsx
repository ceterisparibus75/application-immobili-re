"use client";

import { projectPayments, reviewPortfolio } from "./claim-portfolio";
import { useMemo, useState } from "react";
import { isValidCalendarDate } from "@/lib/date-parse";
import { planClaim, sampleClaim } from "./claim-plan";
import { Button } from "@/components/ui/button";

type Claim = typeof sampleClaim;
type Entry = {
  key: string;
  name: string;
  claim: Claim;
  due: string;
  estimate: boolean;
  cost: number;
  received: number;
  promised: number;
  net: number;
  difference: number | null;
};

const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const euros = (amount: number) => currency.format(amount / 100);

function validDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValidCalendarDate(year, month, day);
}

function reviewPromises(entries: Entry[], asOf: string) {
  const pending = entries.filter(row => row.promised > 0);
  const groups = [
    { label: "Date dépassée", rows: pending.filter(row => row.due && row.due < asOf) },
    { label: "À la date de suivi", rows: pending.filter(row => row.due === asOf) },
    { label: "À venir", rows: pending.filter(row => row.due > asOf) },
    { label: "Sans date annoncée", rows: pending.filter(row => !row.due) },
  ];
  return groups.filter(group => group.rows.length > 0);
}

function followUp({ claim }: Entry) {
  const actions = [];
  if (!claim.reportReady) actions.push("Constat manquant");
  if (claim.postponed) actions.push("Nouvelle date à confirmer");
  else if (!claim.proofReady) actions.push("Fin des travaux à justifier");
  return actions;
}

const needsFollowUp = (row: Entry) => followUp(row).length > 0;

function PaymentScenario({ entries }: { entries: Entry[] }) {
  const [until, setUntil] = useState("");
  const [rate, setRate] = useState(100);
  const [excluded, setExcluded] = useState("");
  const options = entries.filter(row => row.promised > 0);
  const scenario = projectPayments(entries, until, rate, excluded);
  return <details className="mt-3 border-t pt-2">
    <summary className="cursor-pointer font-medium">Simuler un versement partiel ou différé</summary>
    <p className="my-2">Seuls les soldes promis sont simulés. Une date limite écarte les versements ultérieurs ou sans date.
      Le pourcentage s’applique par dossier, arrondi au centime et plafonné au reste à charge.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label>Versements jusqu’au
        <input className="mt-1 block w-full rounded border bg-background p-2" type="date" min="1900-01-01" max="2100-12-31"
          value={until} onChange={event => setUntil(event.target.value)} />
      </label>
      <label>Part simulée · {rate} %
        <input type="range" min={0} max={100} step={1} className="block w-full" value={rate}
          onChange={event => setRate(Number(event.target.value))} />
      </label>
      <label>Dossier à écarter des versements
        <select className="mt-1 block w-full rounded border bg-background p-2" value={excluded} onChange={event => setExcluded(event.target.value)}>
          <option value="">Aucun</option>
          {options.map(row => <option key={row.key} value={row.key}>{row.name}</option>)}
        </select>
      </label>
    </div>
    {until && !validDate(until) ? <p role="alert">Choisissez une limite entre 1900 et 2100.</p> :
      <p aria-live="polite" className="my-2 font-semibold">Versements simulés · {euros(scenario.covered)} — Reste projeté · {euros(scenario.remaining)}</p>}
    <Button type="button" variant="outline" onClick={() => { setUntil(""); setRate(100); setExcluded(""); }}>
      Rétablir toutes les promesses
    </Button>
  </details>;
}

export function ClaimOverview({ claim, provisional, load }: {
  claim: Claim; provisional: boolean; load: (claim: Claim) => void;
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [previous, setPrevious] = useState<Entry[] | null>(null);
  function updateTable(next: Entry[]) {
    setPrevious(entries);
    setEntries(next);
  }
  const partial = entries.filter(row => row.received > 0 && row.promised > 0);
  const refused = entries.filter(row => row.claim.refused);
  const portfolio = useMemo(() => reviewPortfolio(entries), [entries]);
  const [name, setName] = useState("");
  const [due, setDue] = useState("");
  const [asOf, setAsOf] = useState(sampleClaim.review);
  const key = name.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
  const existing = entries.find(entry => entry.key === key);
  const result = planClaim(claim);
  const hasPromise = (result.promised ?? 0) > 0;
  const invalidDue = hasPromise && !!due && (!validDate(due) || due < claim.reported);
  const sum = (field: "cost" | "received" | "promised" | "net") =>
    entries.reduce((total, entry) => total + entry[field], 0);
  const safe = (["cost", "received", "promised", "net"] as const).every(field => {
    const next = result[field];
    return next === undefined || Number.isSafeInteger(sum(field) - (existing?.[field] ?? 0) + next);
  });

  function include() {
    if (!key || "error" in result || provisional || invalidDue || !safe) return;
    const { cost, received, promised, net } = result;
    const row = { key, difference: result.difference, due: hasPromise ? due : "", name: name.trim(), claim, estimate: !result.invoices.length, cost, received, promised, net };
    updateTable(existing ? entries.map(entry => entry.key === key ? row : entry) : [...entries, row]);
    setName("");
    setDue("");
  }

  return <section className="space-y-3 border-t pt-4">
    <h3 className="text-base font-semibold">Tableau des sinistres fictifs</h3>
    <p>Un nom par dossier. Seuls les calculs ajoutés figurent dans les totaux. Reprendre un dossier remplace la saisie
      en cours. Vérifiez les pièces avant de mettre à jour. Recharger la page efface tout le tableau.</p>
    <div className="flex flex-wrap items-end gap-2">
      <label>Nom du dossier fictif
        <input value={name} maxLength={80} autoComplete="off" className="mt-1 block w-full rounded-md border bg-background p-2"
          onChange={event => setName(event.target.value)} />
      </label>
      {hasPromise && <label>Date annoncée du versement (facultative)
        <input type="date" min={claim.reported} value={due} onChange={event => setDue(event.target.value)}
          className="mt-1 block w-full rounded-md border bg-background p-2" />
      </label>}
      <Button type="button" disabled={!key || "error" in result || provisional || invalidDue || !safe} onClick={include}>
        {existing ? `Remplacer « ${existing.name} »` : "Ajouter le calcul"}</Button>
    </div>
    {invalidDue && <p role="alert">La date annoncée doit être valide et ne peut pas précéder le signalement.</p>}
    {provisional && <p>Terminez la comparaison des pièces avant l’ajout.</p>}
    {!safe && <p role="alert">Total trop élevé pour une addition exacte.</p>}
    {previous !== null && <Button type="button" variant="outline" onClick={() => {
      setEntries(previous);
      setPrevious(null);
    }}>Annuler la dernière modification du tableau</Button>}
    {entries.length > 0 && <>
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-semibold">Calendrier des contrôles fictifs</summary>
        <ol>{[...entries].sort((a, b) => a.claim.review.localeCompare(b.claim.review)).map(row =>
          <li key={row.key}><time dateTime={row.claim.review}>{row.claim.review.split("-").reverse().join("/")}</time>
            {" · "}{row.name}{row.claim.postponed && " · date à reconfirmer après report"}</li>)}</ol>
      </details>
      {partial.length > 0 && <p>Versements partiels avec solde promis · {partial.map(row => row.name).join(", ")}.
        Encore attendu · {euros(partial.reduce((total, row) => total + row.promised, 0))}</p>}
      {refused.length > 0 && <p>Dossiers avec refus · {refused.map(row => row.name).join(", ")}.
        Reste à charge actuel · {euros(refused.reduce((total, row) => total + row.net, 0))}.
        Le montant refusé peut être différent.</p>}
      {entries.some(row => row.promised > 0) && <div className="space-y-2 rounded-md border p-3">
        <h4 className="font-semibold">Suivi des indemnités attendues</h4>
        <PaymentScenario key={JSON.stringify(entries.map(row => [row.key, row.promised, row.net, row.due]))} entries={entries} />
        <label>Date de suivi fictive
          <input type="date" className="ml-2 rounded border bg-background p-1" value={asOf}
            onChange={event => setAsOf(event.target.value)} />
        </label>
        <p>Les dates sont indicatives. Aucun rappel ni encaissement automatique.</p>
        {validDate(asOf) ? <ul aria-live="polite">
          {reviewPromises(entries, asOf).map(group => <li key={group.label}>
            <strong>{group.label} · {euros(group.rows.reduce((total, row) => total + row.promised, 0))}</strong>
            {" — "}{group.rows.map(row => row.due && row.due < asOf
              ? row.name + " (" + (Date.parse(asOf) - Date.parse(row.due)) / 86400000 + " j de retard)"
              : row.name).join(", ")}
          </li>)}
        </ul> : <p role="alert">Choisissez une date de suivi valide.</p>}
      </div>}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-semibold">Pièces et interventions à suivre · {entries.filter(needsFollowUp).length}</summary>
        <ul className="divide-y">{entries.filter(needsFollowUp).map(row =>
          <li className="py-2" key={row.key}>{row.name} · {followUp(row).join(" · ")}</li>)}</ul>
        <p>Indications issues des cases cochées, sans contrôle des documents.</p>
      </details>
      <section className="space-y-2 rounded-md border p-3" aria-label="Contrôles entre sinistres">
        <h4 className="font-semibold">Répartition des travaux</h4>
        {entries.some(entry => !entry.estimate) && (portfolio.reconciliation
          ? <p>Brut facturé · {euros(portfolio.reconciliation.gross)} — Avoirs déduits · {euros(portfolio.reconciliation.credits)}</p>
          : <p role="alert">Montants trop élevés pour détailler le brut et les avoirs.</p>)}
        {portfolio.cancelled.length > 0 && <p className="break-words">Factures intégralement compensées par avoir · {portfolio.cancelled.join(" — ")}</p>}
        <p>Factures après avoirs · {euros(portfolio.invoiced)} — Estimations seules · {euros(portfolio.estimates)}</p>
        {entries.some(row => row.difference !== null && row.difference > 0) && <div>
          <strong>Dépassements du dernier devis après avoirs</strong>
          <ul>{entries.map(row => row.difference !== null && row.difference > 0 &&
            <li key={row.key}>{row.name} · +{euros(row.difference)}</li>)}</ul>
        </div>}
        {sum("promised") > 0 && <p>Reste simulé si tous les soldes promis sont reçus · {euros(portfolio.projected)}.
          Chaque dossier est plafonné à son reste à charge. Le total actuel reste inchangé.</p>}
        {portfolio.excess.map(item => <p role="alert" key={item.name}>{item.name} · Le solde promis dépasse
          le reste à charge de {euros(item.amount)}. Vérifier le périmètre de l’indemnité.</p>)}
        {portfolio.alerts.length > 0 && <div role="alert">
          <strong>Factures à rapprocher entre dossiers avant de retenir les totaux</strong>
          <ul>{portfolio.alerts.map(group => <li className="break-words" key={group.key}>
            {group.reason} chez le même fournisseur · {group.details.join(" — ")}
          </li>)}</ul>
        </div>}
      </section>
      <div className="overflow-x-auto">
        <table className="w-full text-right tabular-nums">
          <caption className="pb-2 text-left">Montants en euros · promesses exclues du reste à charge</caption>
          <thead><tr>{["Dossier", "Travaux", "Reçus", "Attendus", "À charge", "Actions"].map(label =>
            <th key={label} scope="col" className="p-2 first:text-left">{label}</th>)}</tr></thead>
          <tbody>{entries.map(entry => <tr key={entry.key} className="border-t">
            <th scope="row" className="p-2 text-left break-words">{entry.name}
              <span className="block font-normal">{entry.estimate ? "Devis" : "Facturé net"}</span></th>
            <td className="p-2">{euros(entry.cost)}</td>
            <td className="p-2">{euros(entry.received)}</td>
            <td className="p-2">{entry.claim.refused ? "Solde refusé" : euros(entry.promised)}
              {entry.due && <time className="block" dateTime={entry.due}>{entry.due.split("-").reverse().join("/")}</time>}</td>
            <td className="p-2">{euros(entry.net)}</td>
            <td className="p-2"><button type="button" className="underline" aria-label={`Reprendre ${entry.name}`}
              onClick={() => { load(entry.claim); setName(entry.name); setDue(entry.due); }}>Reprendre</button>{" · "}
              <button type="button" className="underline" aria-label={`Retirer ${entry.name} du tableau`}
                onClick={() => updateTable(entries.filter(item => item.key !== entry.key))}>Retirer</button></td>
          </tr>)}</tbody>
          <tfoot><tr className="border-t font-semibold"><th scope="row" className="p-2 text-left">Total simulé</th>
            {(["cost", "received", "promised", "net"] as const).map(field =>
              <td className="p-2" key={field}>{euros(sum(field))}</td>)}<td /></tr></tfoot>
        </table>
      </div>
      {entries.some(entry => entry.estimate) && <p>Le total inclut des estimations sur devis.</p>}
      <p>Le rapprochement entre dossiers porte sur les factures positives avec fournisseur renseigné.
        Il compare les références de factures, les références d’avoirs positifs ou la date et le montant avant avoirs. Aucun montant n’est retiré automatiquement.
        Les résultats restent temporaires.</p>
    </>}
  </section>;
}
