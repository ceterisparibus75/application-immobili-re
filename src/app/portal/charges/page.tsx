import { checkCharges } from "@/lib/charge-preflight";
import { allocationLabels, statementNotice } from "@/lib/charge-statement-rules";
import { tenantHistoriesSelect } from "@/lib/lease-state-at";
import { canShareFullStatement } from "@/lib/regularization-holders";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FileBarChart2, TrendingDown, TrendingUp } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";

export default async function PortalChargesPage() {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    redirect("/portal/login");
  }

  // Locataire de la session (tenantId du JWT) : actif, accès portail non révoqué —
  // jamais de recherche par email, qui traverserait les sociétés.
  const portal = await resolvePortalTenant(session);
  if (!portal) redirect("/api/portal/logout");

  const tenants = await prisma.tenant.findMany({
    where: { id: portal.tenantId, societyId: portal.societyId },
    select: { id: true },
  });
  const tenantIds = tenants.map((t) => t.id);

  // Trouver les baux de tous les locataires
  const leases = await prisma.lease.findMany({
    where: { tenantId: { in: tenantIds }, societyId: portal.societyId, deletedAt: null },
    select: { id: true },
  });
  const leaseIds = leases.map((l) => l.id);

  const candidates = await prisma.chargeRegularization.findMany({
    where: { leaseId: { in: leaseIds }, societyId: portal.societyId, isFinalized: true },
    include: {
      lease: {
        include: {
          tenantHistories: tenantHistoriesSelect,
          lot: {
            include: {
              building: { select: { id: true, name: true, addressLine1: true, city: true } },
            },
          },
          society: { select: { name: true } },
        },
      },
    },
    orderBy: [{ fiscalYear: "desc" }],
  });

  const authorized = candidates.filter(r => r.lease.leaseType !== "MOBILITE" && canShareFullStatement(r, portal.tenantId));
  const checks = await checkCharges(prisma, portal.societyId, authorized);
  const regularizations = authorized.filter(r => checks.get(r.id)?.errors.length === 0);
  const byYear = regularizations.reduce(
    (acc, r) => {
      const y = r.fiscalYear;
      if (!acc[y]) acc[y] = [];
      acc[y]!.push(r);
      return acc;
    },
    {} as Record<number, typeof regularizations>
  );

  const years = Object.keys(byYear).map(Number).sort((a, b) => b - a);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Charges locatives</h1>
        <p className="text-muted-foreground">Vos comptes rendus annuels de charges</p>
      </div>

      {regularizations.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <FileBarChart2 className="h-12 w-12 text-muted-foreground mb-4" />
            <h3 className="text-lg font-semibold mb-2">Aucun compte rendu disponible</h3>
            <p className="text-sm text-muted-foreground text-center max-w-md">
              Vos comptes rendus annuels de charges apparaîtront ici dès qu&apos;ils seront établis par votre
              gestionnaire.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {years.map((year) => {
            const yearReports = byYear[year]!;
            return (
              <div key={year} className="space-y-3">
                <h2 className="text-lg font-semibold">Exercice {year}</h2>
                {yearReports.map((report) => {
                  const details = report.details as Record<string, unknown> | null;
                  const categories =
                    (details?.categories as Array<{
                      categoryName: string;
                      allocationMethod: string;
                      allocationRate: number;
                      tenantShare: number;
                      recoverableAmount: number;
                    }> | undefined) ?? [];
                  const balancePositive = report.balance >= 0;
                  return (
                    <Card key={report.id}>
                      <CardHeader>
                        <div className="flex items-center justify-between">
                          <div>
                            <CardTitle className="text-base">{report.lease.lot.building.name}</CardTitle>
                            <p className="text-sm text-muted-foreground">
                              Lot {report.lease.lot.number} &middot; {formatDate(report.periodStart)} &ndash;{" "}
                              {formatDate(report.periodEnd)}
                              {report.lease.society && <> &middot; {report.lease.society.name}</>}
                            </p>
                          </div>
                          <div className="text-right">
                            <div className="flex items-center gap-1 justify-end">
                              {balancePositive ? (
                                <TrendingDown className="h-4 w-4 text-destructive" />
                              ) : (
                                <TrendingUp className="h-4 w-4 text-success" />
                              )}
                              <p
                                className={`text-xl font-bold ${
                                  balancePositive
                                    ? "text-destructive"
                                    : "text-success"
                                }`}
                              >
                                {balancePositive ? "+" : ""}
                                {formatCurrency(report.balance)}
                              </p>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {report.balance === 0 ? "Solde nul" : balancePositive ? "Complément calculé" : "Solde en votre faveur"}
                            </p>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        {/* Résumé */}
                        <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-3">
                          <div className="text-center">
                            <p className="text-xs text-muted-foreground">Votre part</p>
                            <p className="text-sm font-semibold">{formatCurrency(report.totalCharges)}</p>
                          </div>
                          <div className="text-center">
                            <p className="text-xs text-muted-foreground">Provisions appelées</p>
                            <p className="text-sm font-semibold">{formatCurrency(report.totalProvisions)}</p>
                          </div>
                        </div>

                        {/* Détail par catégorie */}
                        {categories.length > 0 && (
                          <div className="space-y-1">
                            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                              Détail par poste
                            </p>
                            <div className="divide-y text-sm">
                              {categories.map((cat, i) => (
                                <div key={i} className="flex items-center justify-between py-1.5">
                                  <div>
                                    <span className="font-medium">{cat.categoryName}</span>
                                    <span className="text-muted-foreground ml-2 text-xs">
                                      ({allocationLabels[cat.allocationMethod] ?? "Clé non renseignée"} · {cat.allocationRate} %)
                                    </span>
                                  </div>
                                  <span className="tabular-nums font-medium">
                                    {formatCurrency(cat.tenantShare)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Solde final */}
                        <div
                          className={`rounded-md p-3 flex items-center justify-between ${
                            balancePositive
                              ? "bg-destructive/10"
                              : "bg-success-soft"
                          }`}
                        >
                          <span className="text-sm font-medium">Solde de régularisation</span>
                          <span
                            className={`text-sm font-bold ${
                              balancePositive
                                ? "text-destructive"
                                : "text-success"
                            }`}
                          >
                            {formatCurrency(report.balance)}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">Solde avant TVA éventuelle, hors suivi des règlements. {statementNotice(report.lease.leaseType)}</p>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
