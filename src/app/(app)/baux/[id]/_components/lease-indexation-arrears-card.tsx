"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, Info, Scale } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";
import type { ArrearsPeriodStatus, SerializedIndexationArrears } from "@/lib/indexation-arrears";

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

const STATUS_LABELS: Record<ArrearsPeriodStatus, string> = {
  OK: "Conforme",
  UNDER_BILLED: "Sous-facturé",
  OVER_BILLED: "Sur-facturé",
  EXCLUDED: "Hors indexation",
  UNKNOWN: "Non calculable",
};

const STATUS_CLASSES: Record<ArrearsPeriodStatus, string> = {
  OK: "text-muted-foreground",
  UNDER_BILLED: "text-[var(--color-status-caution)]",
  OVER_BILLED: "text-[var(--color-status-negative)]",
  EXCLUDED: "text-muted-foreground",
  UNKNOWN: "text-muted-foreground",
};

/**
 * Carte repliable « Rappels d'indexation non facturés (information) » de la
 * fiche bail. Lecture seule : aucune facture n'est émise depuis cette carte.
 */
export function LeaseIndexationArrearsCard({ arrears }: { arrears: SerializedIndexationArrears | null }) {
  const [open, setOpen] = useState(false);
  if (!arrears) return null;

  const notOk = arrears.periods.filter((p) => p.status !== "OK");
  const okCount = arrears.periods.length - notOk.length;
  const hasGap = arrears.totalUnderBilledHT > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-3 text-left"
        >
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            {open ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            )}
            <Scale className="h-4 w-4 text-muted-foreground" />
            Rappels d&apos;indexation non facturés (information)
          </CardTitle>
          {arrears.applicable ? (
            <Badge variant={hasGap ? "warning" : "secondary"} className="shrink-0 tabular-nums">
              {hasGap ? `${formatCurrency(arrears.totalUnderBilledHT)} HT` : "Aucun écart"}
            </Badge>
          ) : (
            <Badge variant="secondary" className="shrink-0">
              Non applicable
            </Badge>
          )}
        </button>
      </CardHeader>
      {open && (
        <CardContent className="space-y-4">
          <p className="flex gap-2 rounded-md border border-blue-200 bg-blue-50/50 p-3 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/20 dark:text-blue-200">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Chiffrage à titre d&apos;information uniquement : <strong>aucune facture n&apos;est émise</strong> et aucun
              appel rétroactif n&apos;est généré. La décision de réclamer ces sommes au locataire relève du gestionnaire.
              Calcul sur les appels de loyer des 5 dernières années (prescription, depuis le{" "}
              {fmtDay(arrears.prescriptionStart)}), loyer théorique recalculé échéance par échéance depuis l&apos;indice
              initial du bail (plafonds légaux et clauses du bail compris).
            </span>
          </p>

          {!arrears.applicable ? (
            <p className="text-sm text-muted-foreground">{arrears.reason}</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <p className="text-xs text-muted-foreground">Loyer sous-facturé</p>
                  <p className="text-lg font-semibold tabular-nums text-[var(--color-status-caution)]">
                    {formatCurrency(arrears.totalUnderBilledHT)} HT
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {arrears.underBilledCount} appel{arrears.underBilledCount > 1 ? "s" : ""}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Loyer sur-facturé</p>
                  <p className="text-lg font-semibold tabular-nums">{formatCurrency(arrears.totalOverBilledHT)} HT</p>
                  <p className="text-[11px] text-muted-foreground">non déduit du total</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Appels contrôlés</p>
                  <p className="text-lg font-semibold tabular-nums">{arrears.periods.length}</p>
                  <p className="text-[11px] text-muted-foreground">{okCount} conforme{okCount > 1 ? "s" : ""}</p>
                </div>
              </div>

              {arrears.warnings.length > 0 && (
                <ul className="space-y-1 text-xs text-amber-800 dark:text-amber-300">
                  {arrears.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}

              {notOk.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th className="pb-2 text-left font-medium">Période</th>
                        <th className="pb-2 text-right font-medium">Facturé HT</th>
                        <th className="pb-2 text-right font-medium">Théorique HT</th>
                        <th className="pb-2 text-right font-medium">Écart</th>
                        <th className="hidden pb-2 pl-3 text-left font-medium md:table-cell">Statut</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {notOk.map((p) => (
                        <tr key={p.invoiceId} className="align-top">
                          <td className="py-2">
                            {fmtDay(p.periodStart)} – {fmtDay(p.periodEnd)}
                            <p className="text-[11px] text-muted-foreground">
                              {p.invoiceNumber ?? "Brouillon"}
                              {p.note ? ` · ${p.note}` : ""}
                            </p>
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {p.billedRentHT !== null ? formatCurrency(p.billedRentHT) : "—"}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {p.theoreticalRentHT !== null ? formatCurrency(p.theoreticalRentHT) : "—"}
                          </td>
                          <td className={`py-2 text-right tabular-nums ${STATUS_CLASSES[p.status]}`}>
                            {p.differenceHT !== null
                              ? `${p.differenceHT > 0 ? "+" : ""}${formatCurrency(p.differenceHT)}`
                              : "—"}
                          </td>
                          <td className={`hidden py-2 pl-3 text-xs md:table-cell ${STATUS_CLASSES[p.status]}`}>
                            {STATUS_LABELS[p.status]}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {arrears.theoreticalSteps.length > 0 && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none">Chaîne du loyer théorique</summary>
                  <ul className="mt-2 space-y-1">
                    {arrears.theoreticalSteps.map((s) => (
                      <li key={`${s.date}-${s.rentHT}`} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                        <span className="shrink-0 tabular-nums">{fmtDay(s.date)}</span>
                        <span className="shrink-0 font-medium tabular-nums text-foreground">{formatCurrency(s.rentHT)}</span>
                        <span className="break-words font-mono text-[11px]">{s.label}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}
