"use client";

import { useState } from "react";
import { planClaim, sampleClaim } from "./claim-plan";

const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const euros = (cents: number) => currency.format(cents / 100);
const field = "mt-1 block w-full min-w-0 rounded-md border bg-background p-2";
const dates = { reported: "Signalement du locataire", visit: "Intervention proposée", review: "Contrôle des travaux" };
const prices = {
  quote: "Devis (€)", invoice: "Facture (€), facultative",
  deductible: "Franchise indicative (€)", received: "Indemnité reçue nette (€)",
};

export function ClaimPlanner() {
  const [claim, setClaim] = useState(sampleClaim);
  const result = planClaim(claim);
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
        <div className="grid gap-3 sm:grid-cols-3">
          {Object.entries(dates).map(([key, title]) => (
            <label key={key} className="min-w-0">{title}
              <input type="date" className={field} value={claim[key as keyof typeof dates]}
                onChange={e => setClaim({ ...claim, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(prices).map(([key, title]) => (
            <label key={key}>{title}
              <input inputMode="decimal" autoComplete="off" className={field} value={claim[key as keyof typeof prices]}
                onChange={e => setClaim({ ...claim, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <p className="text-muted-foreground">La facture remplace le devis. La franchise est déjà prise en compte dans
          l’indemnité nette. Pour un versement incertain, saisir 0.</p>
        <div className="flex flex-wrap gap-4">
          <label><input type="checkbox" checked={claim.reportReady}
            onChange={e => setClaim({ ...claim, reportReady: e.target.checked })} /> Constat disponible</label>
          <label><input type="checkbox" checked={claim.proofReady}
            onChange={e => setClaim({ ...claim, proofReady: e.target.checked })} /> Fin des travaux justifiée</label>
        </div>
        <div aria-live="polite" className="space-y-2 rounded-lg bg-muted p-4">
          {"error" in result ? <p role="alert">{result.error}</p> : <>
            <p className="text-lg font-semibold">Reste simulé après indemnité · {euros(result.net)}</p>
            <p>{result.difference === null ? "Estimation sur devis" : "Facture"} · {euros(result.cost)}
              {result.difference !== null && <> · Écart au devis {euros(result.difference)}</>}
              {" · "}Franchise indicative {euros(result.deductible)}</p>
            <p>{result.contact}</p>
            <p>Contrôle du {claim.review.split("-").reverse().join("/")} · {result.pending.length
              ? result.pending.join(", ") : "Pièces indiquées disponibles. Clôture à examiner manuellement."}</p>
          </>}
        </div>
        <button type="button" className="underline" onClick={() => setClaim(sampleClaim)}>Réinitialiser l’exemple</button>
      </div>
    </details>
  );
}
