"use client";

import { useState } from "react";
import { fields, reviewExpense, type Amounts, type Clause } from "@/lib/commercial-review";
import type { ContractData } from "./lease-detail-tabs";

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const amount = (cents: number) => euros.format(cents / 100);
const control = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm";

export function CommercialReview({ contract }: { contract: Pick<ContractData,
  "indexType" | "baseIndexQuarter" | "rentFreeMonths" | "revisionFrequency"> }) {
  const [values, setValues] = useState<Amounts>({
    total: "", excluded: "0", vacant: "0", disputed: "0", share: "", provisions: "",
  });
  const [reference, setReference] = useState("");
  const [clause, setClause] = useState<Clause>("pending");
  const result = reviewExpense(values, clause, reference);
  return (
    <details className="rounded-xl border bg-card p-5 text-sm">
      <summary className="cursor-pointer font-semibold">Simuler une régularisation commerciale</summary>
      <div className="mt-4 space-y-4">
        <p>Pour un seul local et une période à clé constante, saisissez la dépense déjà ventilée entre locaux.
          Déduisez chaque poste une seule fois. Cette simulation disparaît en quittant l’onglet et ne génère aucune facture.</p>
        <p className="rounded-md bg-muted p-3">
          Franchise de loyer · {contract.rentFreeMonths == null ? "à vérifier" : contract.rentFreeMonths + " mois"}.
          {" "}Vérifiez séparément si elle couvre les charges.
          {" "}Indice · {contract.indexType ? [contract.indexType, contract.baseIndexQuarter || "trimestre à vérifier",
            "périodicité à confirmer (" + contract.revisionFrequency + " mois)"].join(" · ") : "à vérifier"}.
          {" "}Aucune indexation appliquée ici.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Version du bail, clause, pièce et période
            <input autoComplete="off" className={control} maxLength={160} value={reference}
              onChange={e => setReference(e.target.value)} />
          </label>
          <label>Répartition après vérification
            <select className={control} value={clause} onChange={e => setClause(e.target.value as Clause)}>
              <option value="pending">À qualifier</option>
              <option value="confirmed">Part locataire confirmée</option>
              <option value="owner">Bailleur seul, franchise comprise</option>
            </select>
          </label>
          {(Object.keys(fields) as (keyof Amounts)[]).map(key => (
            <label key={key}>{fields[key]}
              <input autoComplete="off" className={control} inputMode="decimal" maxLength={12}
                disabled={key === "share" && clause === "owner"}
                value={key === "share" && clause === "owner" ? "0" : values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <div aria-live="polite" className="space-y-2 rounded-md bg-muted p-3 tabular-nums">
          {"error" in result ? result.error : <>
            <p>Base après déductions · {amount(result.eligible)}
              {result.known && (clause === "confirmed" ? " × " + values.share + " %" : " × 0 %")}</p>
            <p>Locataire · {amount(result.tenant)} · Bailleur, vacance incluse · {amount(result.owner)}
              {" "}· En attente · {amount(result.pending)}</p>
            <strong>{result.balance === null
              ? (result.known ? "Contestation en cours, solde suspendu." : "Vérifiez la clause et renseignez la référence avant de calculer le solde.")
              : result.balance === 0 ? "Provisions équilibrées" :
                (result.balance > 0 ? "Complément estimé · " : "Excédent de provisions · ") + amount(Math.abs(result.balance))}</strong>
          </>}
        </div>
      </div>
    </details>
  );
}
