"use client";

import { ClaimOverview } from "./claim-overview";
import { useState } from "react";
import { type ClaimInvoice, type ClaimDocument, planClaim, sampleClaim } from "./claim-plan";

const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const euros = (cents: number) => currency.format(cents / 100);
const field = "mt-1 block w-full min-w-0 rounded-md border bg-background p-2";
const dates = { reported: "Signalement du locataire", visit: "Intervention proposée", finish: "Fin prévue (facultative)", review: "Contrôle des travaux" };
const prices = {
  quote: "Devis (€)", revised: "Dernier devis révisé (€), facultatif", promised: "Solde promis non reçu (€)",
  deductible: "Franchise indicative (€)", received: "Indemnité reçue nette (€)",
};

function DocumentFields({ title, item, update, remove }: {
  title: string; item: ClaimDocument; update: (patch: Partial<ClaimDocument>) => void; remove: () => void;
}) {
  return <div className="grid items-end gap-3 sm:grid-cols-3">
    <label>Référence · {title.toLowerCase()}
      <input className={field} autoComplete="off" value={item.reference}
        onChange={e => update({ reference: e.target.value })} /></label>
    <label>{title} (€)
      <input className={field} autoComplete="off" inputMode="decimal" value={item.amount}
        onChange={e => update({ amount: e.target.value })} /></label>
    <button type="button" className="underline" onClick={remove}>Retirer {title.toLowerCase()}</button>
  </div>;
}

export function ClaimPlanner() {
  const [claim, setClaim] = useState(sampleClaim);
  const [reset, setReset] = useState(0);
  const [checked, setChecked] = useState<number[]>([]);
  const setBills = (bills: ClaimInvoice[]) => {
    setChecked([]);
    setClaim({ ...claim, bills });
  };
  const updateBill = (index: number, patch: Partial<ClaimInvoice>) =>
    setBills(claim.bills.map((bill, i) => i === index ? { ...bill, ...patch } : bill));
  const result = planClaim(claim);
  const provisional = result.comparisons?.some((_, index) => !checked.includes(index));
  return (
    <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Simuler un sinistre locataire</summary>
      <div className="mt-4 space-y-4">
        <p>Ticket fictif · Dégât des eaux. Aucune réservation, déclaration ou écriture.
          Saisir uniquement des hypothèses fictives. Recharger efface les modifications.</p>
        <label className="block">Zone touchée
          <select className={field} value={claim.scope}
            onChange={e => setClaim({ ...claim, scope: e.target.value })}>
            <option value="unknown">À qualifier</option>
            <option value="private">Partie privative</option>
            <option value="common">Parties communes</option>
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(dates).map(([key, title]) => (
            <label key={key} className="min-w-0">{title}
              <input type="date" className={field} value={claim[key as keyof typeof dates]}
                onChange={e => setClaim({ ...claim, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(prices).map(([key, title]) => (
            <label key={key}>{title}
              <input disabled={((key === "quote" || key === "revised") && claim.cancelled) || (key === "promised" && claim.refused)}
                inputMode="decimal" autoComplete="off" className={field} value={claim[key as keyof typeof prices]}
                onChange={e => setClaim({ ...claim, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <p className="text-muted-foreground">La dernière révision remplace le devis initial.
          Saisir le cumul net reçu et seulement le solde encore promis.
          En cas de report, ajuster les dates de travaux et de contrôle.</p>
        <h3 className="font-semibold">Factures et avoirs de cette intervention</h3>
        <p>Le total net remplace le devis. Laisser vides les montants des factures absentes.
          Utiliser une référence unique par pièce. Exclure les acomptes déjà inclus dans une facture finale.</p>
        {claim.bills.map((bill, i) => (
          <fieldset key={i} className="space-y-3 rounded-lg border p-3">
            <DocumentFields title={`Facture ${i + 1}`} item={bill} update={patch => updateBill(i, patch)}
              remove={() => setBills(claim.bills.filter((_, n) => n !== i))} />
            <div className="grid gap-3 sm:grid-cols-2">
              <label>Fournisseur de la facture {i + 1} (facultatif)
                <input className={field} autoComplete="off" value={bill.supplier ?? ""}
                  onChange={e => updateBill(i, { supplier: e.target.value })} /></label>
              <label>Date d’émission de la facture {i + 1} (facultative)
                <input type="date" className={field} value={bill.issued ?? ""}
                  onChange={e => updateBill(i, { issued: e.target.value })} /></label>
            </div>
            {bill.credits.map((credit, j) => (
              <DocumentFields key={j} title={`Avoir ${i + 1}.${j + 1}`} item={credit}
                update={patch => updateBill(i, { credits: bill.credits.map((c, n) => n === j ? { ...c, ...patch } : c) })}
                remove={() => updateBill(i, { credits: bill.credits.filter((_, n) => n !== j) })} />
            ))}
            <button type="button" className="underline" onClick={() =>
              updateBill(i, { credits: [...bill.credits, { reference: "", amount: "" }] })}>
              Ajouter un avoir à la facture {i + 1}</button>
            {bill.credits.length > 0 && <p>Retirer cette facture retire aussi ses avoirs.</p>}
          </fieldset>
        ))}
        <button type="button" className="underline" onClick={() =>
          setBills([...claim.bills, { reference: "", amount: "", credits: [] }])}>Ajouter une facture</button>
        <div className="flex flex-wrap gap-4">
          <label><input type="checkbox" checked={claim.cancelled}
            onChange={e => setClaim({ ...claim, cancelled: e.target.checked })} /> Devis annulé</label>
          <label><input type="checkbox" checked={claim.postponed}
            onChange={e => setClaim({ ...claim, postponed: e.target.checked, proofReady: false })} /> Intervention reportée</label>
          <label><input type="checkbox" checked={claim.refused}
            onChange={e => setClaim({ ...claim, refused: e.target.checked, promised: "0" })} /> Indemnité restante refusée</label>
          <label><input type="checkbox" checked={claim.reportReady}
            onChange={e => setClaim({ ...claim, reportReady: e.target.checked })} /> Constat disponible</label>
          <label><input type="checkbox" disabled={claim.postponed} checked={claim.proofReady}
            onChange={e => setClaim({ ...claim, proofReady: e.target.checked })} /> Fin des travaux justifiée</label>
        </div>
        <div aria-live="polite" className="space-y-2 rounded-lg bg-muted p-4">
          {result.comparisons?.map((group, index) => (
            <div key={index} className="space-y-2 rounded-lg border bg-background p-3 break-words">
              <p className="font-semibold">{group.reason === "sameDate"
                ? "Doublon probable · Même fournisseur, même date et même montant"
                : group.reason === "credits" ? `Avoirs à comparer sur ${group.parent}`
                : group.reason === "unknownSupplier" ? "Comparer les factures · Fournisseur manquant"
                : "Factures à comparer · Même fournisseur, dates différentes ou manquantes"}
                {" · "}{euros(group.amount)} par pièce</p>
              <ul>
                {group.reason === "credits"
                  ? group.items.map(item => <li key={item.reference}>Avoir {item.reference}</li>)
                  : group.items.map(item => <li key={item.reference}>
                      {item.reference} · {item.supplier?.trim() || "Fournisseur inconnu"} · {item.issued?.split("-").reverse().join("/") || "Date inconnue"}
                      {item.credits.map(c => <span key={c.reference}> · Avoir {c.reference} de {c.amount} €</span>)}
                    </li>)}
              </ul>
              <p>Vérifiez les originaux. Retirez une saisie uniquement en cas de doublon. Sinon, confirmez que les pièces sont distinctes.</p>
              <label><input type="checkbox" checked={checked.includes(index)}
                onChange={e => setChecked(e.target.checked ? [...checked, index] : checked.filter(n => n !== index))} />
                {" "}{group.reason === "credits" ? "Avoirs distincts" : "Dépenses distinctes"} · {group.items.map(item => item.reference).join(", ")}
              </label>
            </div>
          ))}
          {"error" in result ? <p role="alert">{result.error}</p> : <>
            {provisional && <p className="font-semibold">Total provisoire · Toutes les saisies restent comptées.</p>}
            <p className="text-lg font-semibold">Reste simulé après indemnité · {euros(result.net)}</p>
            <p>{result.invoices.length
              ? <>Factures retenues · {result.invoices.map(euros).join(" + ")}
                  {result.invoices.length > 1 && <> = {euros(result.gross)}</>}
                  {result.credits > 0 && <> − {euros(result.credits)} d’avoirs = {euros(result.cost)}</>}
                  {result.difference === null ? " · Devis annulé exclu" : <> · Écart au devis {claim.revised.trim() && "révisé "}{euros(result.difference)}</>}</>
              : <>Estimation sur devis {claim.revised.trim() && "révisé "}· {euros(result.cost)}</>}</p>
            <p>{euros(result.cost)} de travaux − {euros(result.received)} nets reçus = {euros(result.net)} à charge.</p>
            <p>{claim.refused ? "Solde refusé" : <>Solde promis non reçu · {euros(result.promised)}</>} (non déduit).
              {" "}Franchise indicative de {euros(result.deductible)} déjà incluse dans le calcul de l’indemnité nette.</p>
            <p>{result.contact}</p>
            <p>Contrôle du {claim.review.split("-").reverse().join("/")} · {provisional && "pièces à comparer, "}{result.pending.length
              ? result.pending.join(", ") : provisional ? "contrôle à terminer." : "Pièces indiquées disponibles. Clôture à examiner manuellement."}</p>
          </>}
        </div>
        <ClaimOverview key={reset} claim={claim} provisional={!!provisional}
          load={saved => { setChecked([]); setClaim(saved); }} />
        <p>Réinitialiser efface aussi le tableau des sinistres.</p>
        <button type="button" className="underline" onClick={() => { setReset(reset + 1); setChecked([]); setClaim(sampleClaim); }}>Réinitialiser l’exemple</button>
      </div>
    </details>
  );
}
