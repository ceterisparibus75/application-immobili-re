import Link from "next/link";
import { CheckCircle2, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";
import { PAYMENT_FREQUENCY_LABELS } from "@/lib/indexation-labels";
import type { IndexationRow } from "@/lib/indexation-dashboard";

/** Écart minimal affiché (par échéance de loyer). */
const GAP_THRESHOLD = 0.5;

export function GapAnalysisCard({ rows }: { rows: IndexationRow[] }) {
  const computable = rows.filter((r) => r.gap.computable);
  const notComputable = rows.filter((r) => !r.gap.computable);
  const underIndexed = computable
    .filter((r) => (r.gap.gapPerPeriodHT ?? 0) > GAP_THRESHOLD)
    .sort((a, b) => (b.gap.gapAnnualHT ?? 0) - (a.gap.gapAnnualHT ?? 0));
  const overIndexed = computable.filter((r) => (r.gap.gapPerPeriodHT ?? 0) < -GAP_THRESHOLD);
  const recoverable = underIndexed.reduce((s, r) => s + r.gap.recoverableAnnualHT, 0);
  const lost = underIndexed.reduce((s, r) => s + r.gap.lostAnnualHT, 0);

  if (computable.length === 0 && notComputable.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-primary" />
              Analyse des écarts d&apos;indexation
            </CardTitle>
            <CardDescription>
              Loyer perçu comparé au loyer théorique recalculé depuis l&apos;indice initial du bail (ou le dernier
              avenant de loyer), annualisé selon la périodicité de paiement
            </CardDescription>
          </div>
          {underIndexed.length > 0 && (
            <div className="grid shrink-0 grid-cols-2 gap-4 text-right">
              <div>
                <p className="text-xs text-muted-foreground">Récupérable / an</p>
                <p className="text-xl font-bold tabular-nums text-[var(--color-status-caution)]">{formatCurrency(recoverable)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Perdu / an</p>
                <p className="text-xl font-bold tabular-nums text-[var(--color-status-negative)]">{formatCurrency(lost)}</p>
              </div>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {underIndexed.length === 0 ? (
          <div className="flex items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/50 px-4 py-3 dark:border-emerald-800 dark:bg-emerald-950/20">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
            <p className="text-sm text-emerald-800 dark:text-emerald-300">
              Aucun loyer sous-indexé : les loyers perçus correspondent au loyer théorique.
            </p>
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="pb-2 text-left font-medium">Locataire / Lot</th>
                    <th className="pb-2 text-right font-medium">Perçu HT</th>
                    <th className="pb-2 text-right font-medium">Théorique HT</th>
                    <th className="pb-2 text-right font-medium">Écart annuel</th>
                    <th className="pb-2 text-right font-medium">Récupérable</th>
                    <th className="pb-2 text-right font-medium">Perdu</th>
                    <th className="hidden pb-2 pl-3 text-left font-medium lg:table-cell">Référence</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {underIndexed.map((r) => (
                    <tr key={r.leaseId} className="align-top">
                      <td className="py-2.5">
                        <Link href={`/baux/${r.leaseId}`} className="font-medium hover:underline">
                          {r.tenantName}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {r.lotLabel} · {r.regimeLabel} · loyer {PAYMENT_FREQUENCY_LABELS[r.paymentFrequency] ?? r.paymentFrequency}
                        </p>
                      </td>
                      <td className="py-2.5 text-right tabular-nums">{formatCurrency(r.currentRentHT)}</td>
                      <td className="py-2.5 text-right tabular-nums font-medium">{formatCurrency(r.gap.theoreticalRentHT ?? 0)}</td>
                      <td className="py-2.5 text-right tabular-nums">
                        +{formatCurrency(r.gap.gapAnnualHT ?? 0)}
                        {r.gap.gapPct !== null && <p className="text-[11px] text-muted-foreground">{r.gap.gapPct.toFixed(1)} %</p>}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-[var(--color-status-caution)]">
                        {r.gap.recoverableAnnualHT > 0 ? formatCurrency(r.gap.recoverableAnnualHT) : "—"}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-[var(--color-status-negative)]">
                        {r.gap.lostAnnualHT > 0 ? formatCurrency(r.gap.lostAnnualHT) : "—"}
                      </td>
                      <td className="hidden py-2.5 pl-3 text-[11px] text-muted-foreground lg:table-cell">
                        {r.gap.referenceLabel}
                        {r.gap.rebasedOn && <p>Depuis : {r.gap.rebasedOn}</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="space-y-2 sm:hidden">
              {underIndexed.map((r) => (
                <li key={r.leaseId} className="space-y-1 rounded-lg border p-3 text-sm">
                  <Link href={`/baux/${r.leaseId}`} className="font-medium hover:underline">
                    {r.tenantName}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {r.lotLabel} · {r.regimeLabel}
                  </p>
                  <p className="tabular-nums">
                    {formatCurrency(r.currentRentHT)} perçu · {formatCurrency(r.gap.theoreticalRentHT ?? 0)} théorique
                    <span className="text-xs text-muted-foreground"> / échéance {PAYMENT_FREQUENCY_LABELS[r.paymentFrequency] ?? ""}</span>
                  </p>
                  <p className="text-xs tabular-nums">
                    Écart +{formatCurrency(r.gap.gapAnnualHT ?? 0)}/an ·{" "}
                    <span className="text-[var(--color-status-caution)]">récupérable {formatCurrency(r.gap.recoverableAnnualHT)}</span> ·{" "}
                    <span className="text-[var(--color-status-negative)]">perdu {formatCurrency(r.gap.lostAnnualHT)}</span>
                  </p>
                  {r.gap.referenceLabel && <p className="text-[11px] text-muted-foreground">{r.gap.referenceLabel}</p>}
                </li>
              ))}
            </ul>
          </>
        )}
        {(overIndexed.length > 0 || notComputable.length > 0) && (
          <div className="space-y-1 text-xs text-muted-foreground">
            {overIndexed.length > 0 && (
              <p>
                {overIndexed.length} bail{overIndexed.length > 1 ? "x" : ""} au-dessus du loyer théorique :{" "}
                {overIndexed.map((r, i) => (
                  <span key={r.leaseId}>
                    {i > 0 ? ", " : ""}
                    <Link href={`/baux/${r.leaseId}`} className="hover:underline">
                      {r.tenantName}
                    </Link>{" "}
                    ({formatCurrency(r.gap.gapAnnualHT ?? 0)}/an)
                  </span>
                ))}
                .
              </p>
            )}
            {notComputable.length > 0 && (
              <p>
                {notComputable.length} bail{notComputable.length > 1 ? "x" : ""} non analysable{notComputable.length > 1 ? "s" : ""} :{" "}
                {notComputable.map((r, i) => (
                  <span key={r.leaseId}>
                    {i > 0 ? ", " : ""}
                    <Link href={`/baux/${r.leaseId}`} className="hover:underline">
                      {r.tenantName}
                    </Link>{" "}
                    ({r.gap.reason})
                  </span>
                ))}
                .
              </p>
            )}
          </div>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Récupérable : rattrapage possible par une révision (échelle mobile et clauses contractuelles : écart complet ;
          habitation loi 1989 : variation de la dernière échéance non encore réclamée). Perdu : années non réclamées en
          habitation (art. 17-1, pas de rattrapage), y compris les révisions rejetées ou abandonnées, et loyers gelés (DPE F/G).
        </p>
      </CardContent>
    </Card>
  );
}
