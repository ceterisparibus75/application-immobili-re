import { redirect } from "next/navigation";
import { getFullSession } from "@/lib/auth-session";
import { getBillingConsistencyReport } from "@/actions/billing-consistency";
import { BILLING_ANOMALY_LABELS } from "@/lib/billing-consistency";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SocietySwitchLink } from "@/app/(app)/proprietaire/_components/society-switch-link";
import { AlertTriangle, CheckCircle2, ExternalLink } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { INVOICE_STATUS_LABELS } from "@/lib/labels/invoice-status";
import type { InvoiceStatus } from "@/generated/prisma/client";

export const metadata = { title: "Cohérence de la facturation" };
export const dynamic = "force-dynamic";

/**
 * Contrôle de cohérence de la facturation (15/12/2026) : lecture seule, par
 * société où l'utilisateur est administrateur. Chaque ligne mène à la fiche ;
 * aucune correction automatique de masse.
 */
export default async function CoherenceFacturationPage() {
  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  const result = await getBillingConsistencyReport();
  const societies = result.success ? result.data ?? [] : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Cohérence de la facturation</h1>
        <p className="text-muted-foreground">
          Contrôles en lecture seule, recalculés à chaque chargement : avoirs non lettrés ou de montant positif,
          statuts « Payée » non couverts, factures déjà couvertes encore impayées, quittances dont l'appel de loyer n'est pas payé,
          appels de loyer en double pour un même bail et une même période.
          Chaque ligne ouvre la fiche concernée ; la correction se fait au cas par cas.
        </p>
      </div>

      {!result.success && (
        <Card className="border-danger-border bg-danger-soft/40">
          <CardContent className="py-4 text-sm text-danger">{result.error}</CardContent>
        </Card>
      )}

      {result.success && societies.length === 0 && (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            Aucune société dont vous êtes administrateur.
          </CardContent>
        </Card>
      )}

      {societies.map((society) => (
        <Card key={society.societyId}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {society.societyName}
              {society.totalAnomalies === 0 ? (
                <Badge variant="success">Aucune anomalie</Badge>
              ) : (
                <Badge variant="danger">
                  {society.totalAnomalies} anomalie{society.totalAnomalies > 1 ? "s" : ""}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            {society.checks.map((check) => {
              const label = BILLING_ANOMALY_LABELS[check.kind];
              return (
                <section key={check.kind} className="space-y-2">
                  <div className="flex items-start gap-2">
                    {check.count === 0 ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                    ) : (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
                    )}
                    <div className="min-w-0">
                      <h2 className="text-sm font-medium">
                        {label.title} <span className="tabular-nums text-muted-foreground">({check.count})</span>
                      </h2>
                      <CardDescription>{label.description}</CardDescription>
                    </div>
                  </div>
                  {check.rows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-xs text-muted-foreground">
                            <th className="pb-2 text-left font-medium">Pièce</th>
                            <th className="pb-2 text-left font-medium">Locataire</th>
                            <th className="pb-2 text-right font-medium">Montant</th>
                            <th className="pb-2 text-left font-medium">Constat</th>
                            <th className="pb-2 text-right font-medium">
                              <span className="sr-only">Action</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {check.rows.map((row) => (
                            <tr key={row.invoiceId}>
                              <td className="py-2 whitespace-nowrap">{row.invoiceNumber ?? "Brouillon"}</td>
                              <td className="py-2">{row.tenantName}</td>
                              <td className="py-2 text-right tabular-nums whitespace-nowrap">{formatCurrency(row.amount)}</td>
                              <td className="py-2 text-xs text-muted-foreground">
                                {row.detail}
                                {row.related && row.related.length > 0 && (
                                  <ul className="mt-2 space-y-1.5">
                                    {row.related.map((inv) => (
                                      <li key={inv.invoiceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-foreground">
                                        <span className="font-medium">{inv.invoiceNumber ?? "Sans numéro"}</span>
                                        <span>{INVOICE_STATUS_LABELS[inv.status as InvoiceStatus] ?? inv.status}</span>
                                        <span className="tabular-nums">Montant {formatCurrency(inv.amount)}</span>
                                        <span className="tabular-nums">Payé {formatCurrency(inv.paid)}</span>
                                        {inv.credited > 0 && (
                                          <span className="tabular-nums">Avoirs {formatCurrency(inv.credited)}</span>
                                        )}
                                        {inv.neutralized && <Badge variant="secondary">Neutralisé par avoir</Badge>}
                                        <SocietySwitchLink
                                          href={`/facturation/${inv.invoiceId}`}
                                          societyId={society.societyId}
                                          className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium hover:bg-muted"
                                        >
                                          Ouvrir la fiche
                                          <span className="sr-only"> {inv.invoiceNumber ?? ""}</span>
                                          <ExternalLink className="h-3 w-3" aria-hidden />
                                        </SocietySwitchLink>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </td>
                              <td className="py-2 text-right">
                                {!row.related && (
                                <SocietySwitchLink
                                  href={`/facturation/${row.invoiceId}`}
                                  societyId={society.societyId}
                                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted"
                                >
                                  Ouvrir la fiche
                                  <ExternalLink className="h-3 w-3" aria-hidden />
                                </SocietySwitchLink>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {check.count > check.rows.length && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {check.rows.length} premières lignes affichées sur {check.count}.
                        </p>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
