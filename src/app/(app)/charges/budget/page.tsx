import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, TrendingDown, TrendingUp, Minus, SlidersHorizontal, ChevronRight, CheckCircle, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrency } from "@/lib/utils";
import { getChargeBudgetSummary } from "@/actions/charge-budget";
import { getTenantChargeDetail } from "@/actions/charge-tenant-detail";
import { prisma } from "@/lib/prisma";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Budget prévisionnel des charges" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ChargeBudgetPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const params = await searchParams;
  const currentYear = new Date().getFullYear();
  const year = typeof params.year === "string" ? parseInt(params.year) : currentYear;
  const buildingId = typeof params.buildingId === "string" ? params.buildingId : undefined;

  const [result, buildings, tenantDetail] = await Promise.all([
    getChargeBudgetSummary(societyId, year, buildingId),
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    buildingId ? getTenantChargeDetail(societyId, buildingId, year) : Promise.resolve(null),
  ]);

  const data = result.success ? result.data : null;
  const tenants = tenantDetail?.success ? tenantDetail.data : null;
  const selectedBuilding = buildingId ? buildings.find((b) => b.id === buildingId) : null;

  const years = Array.from({ length: 5 }, (_, i) => currentYear - 2 + i);

  function buildUrl(newYear?: number, newBuildingId?: string | null) {
    const p = new URLSearchParams();
    if (newYear !== undefined) p.set("year", String(newYear));
    if (newBuildingId) p.set("buildingId", newBuildingId);
    const qs = p.toString();
    return `/charges/budget${qs ? `?${qs}` : ""}`;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour aux charges" variant="ghost" size="icon">
          <Link href="/charges">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Budget prévisionnel des charges</h1>
          <p className="text-muted-foreground">Provisions appelées vs charges récupérables par immeuble</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Exercice :</span>
          <div className="flex gap-1">
            {years.map((y) => (
              <Button key={y} asChild variant={y === year ? "default" : "outline"} size="sm" className="min-w-[60px]">
                <Link href={buildUrl(y, buildingId)}>
                  {y}
                </Link>
              </Button>
            ))}
          </div>
        </div>

        {buildings.length > 1 && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Immeuble :</span>
            <div className="flex flex-wrap gap-1">
              <Button asChild variant={!buildingId ? "default" : "outline"} size="sm">
                <Link href={buildUrl(year, null)}>Tous</Link>
              </Button>
              {buildings.map((b) => (
                <Button key={b.id} asChild variant={buildingId === b.id ? "default" : "outline"} size="sm">
                  <Link href={buildUrl(year, b.id)}>{b.name}</Link>
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>

      {!result.success && (
        <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{result.error}</div>
      )}

      {data && (
        <>
          {/* Totals summary */}
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label="Provisions appelées" value={formatCurrency(data.totals.totalProvisions)} detail={`Appels de charges ${year}`} />
            <StatCard
              label="Charges récupérables"
              value={formatCurrency(data.totals.actualCharges)}
              detail={
                data.totals.theoreticalCharges !== data.totals.actualCharges
                  ? `Imputables aux locataires ${year} — part théorique ${formatCurrency(data.totals.theoreticalCharges)}`
                  : `Imputables aux locataires ${year}`
              }
            />
            <StatCard
              label="Solde prévisionnel"
              value={`${data.totals.balance >= 0 ? "+" : ""}${formatCurrency(data.totals.balance)}`}
              valueTone={data.totals.balance >= 0 ? "success" : "danger"}
              className={data.totals.balance >= 0 ? "border-success-border bg-success-soft" : "border-danger-border bg-danger-soft"}
              detail={data.totals.balance >= 0 ? "Excédent de provisions" : "Déficit de provisions"}
            />
          </div>

          {/* Per building table */}
          {data.buildings.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                Aucune donnée pour cet exercice.
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Détail par immeuble</CardTitle>
                <p className="text-xs text-muted-foreground">Cliquez sur un immeuble pour le détail locataires</p>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-muted-foreground">
                        <th className="pb-3 text-left font-medium">Immeuble</th>
                        <th className="pb-3 text-right font-medium">Provisions</th>
                        <th className="pb-3 text-right font-medium">Charges récupérables</th>
                        <th className="pb-3 text-right font-medium">Part théorique</th>
                        <th className="pb-3 text-right font-medium">Solde</th>
                        <th className="pb-3 text-right font-medium">Taux consommé</th>
                        <th className="pb-3" />
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {data.buildings.map((row) => {
                        const pct = row.totalProvisions > 0
                          ? Math.round((row.actualCharges / row.totalProvisions) * 100)
                          : null;
                        const isOver = row.balance < 0;
                        const isEven = row.balance === 0;
                        const isSelected = buildingId === row.buildingId;
                        return (
                          <tr
                            key={row.buildingId}
                            className={`transition-colors ${isSelected ? "bg-muted/50" : "hover:bg-muted/30"}`}
                          >
                            <td className="py-3 pr-4">
                              <Link
                                href={isSelected ? buildUrl(year, null) : buildUrl(year, row.buildingId)}
                                className="group flex items-center gap-1"
                              >
                                <span className="font-medium group-hover:text-primary transition-colors">{row.buildingName}</span>
                                <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${isSelected ? "rotate-90" : ""}`} />
                              </Link>
                              <p className="text-xs text-muted-foreground">{row.buildingCity}</p>
                              {row.warnings.length > 0 && (
                                <ul className="mt-1 space-y-0.5 text-xs text-warning">
                                  {row.warnings.map((w) => (
                                    <li key={w}>{w}</li>
                                  ))}
                                </ul>
                              )}
                            </td>
                            <td className="py-3 text-right tabular-nums">{formatCurrency(row.totalProvisions)}</td>
                            <td className="py-3 text-right tabular-nums">{formatCurrency(row.actualCharges)}</td>
                            <td
                              className="py-3 text-right tabular-nums text-muted-foreground"
                              title="Charges × taux récupérable de la catégorie, tous lots confondus (lots vacants et exclusions compris)"
                            >
                              {formatCurrency(row.theoreticalCharges)}
                            </td>
                            <td className="py-3 text-right tabular-nums">
                              <span className={`flex items-center justify-end gap-1 font-medium ${
                                isOver ? "text-danger" : isEven ? "text-muted-foreground" : "text-success"
                              }`}>
                                {isOver ? <TrendingDown className="h-3.5 w-3.5" /> : isEven ? <Minus className="h-3.5 w-3.5" /> : <TrendingUp className="h-3.5 w-3.5" />}
                                {row.balance >= 0 ? "+" : ""}{formatCurrency(row.balance)}
                              </span>
                            </td>
                            <td className="py-3 text-right">
                              {pct !== null ? (
                                <div className="flex items-center justify-end gap-2">
                                  <div className="w-20 h-1.5 rounded-full bg-muted overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${pct > 100 ? "bg-danger" : pct > 80 ? "bg-warning" : "bg-success"}`}
                                      style={{ width: `${Math.min(pct, 100)}%` }}
                                    />
                                  </div>
                                  <span className={`text-xs tabular-nums ${pct > 100 ? "text-danger font-medium" : "text-muted-foreground"}`}>
                                    {pct}%
                                  </span>
                                </div>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="py-3 pl-2">
                              <Button asChild variant="ghost" size="icon" title="Gérer les clés de répartition">
                                <Link href={`/charges/categories?buildingId=${row.buildingId}`}>
                                  <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                                </Link>
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    {data.buildings.length > 1 && (
                      <tfoot>
                        <tr className="border-t font-semibold">
                          <td className="pt-3">Total</td>
                          <td className="pt-3 text-right tabular-nums">{formatCurrency(data.totals.totalProvisions)}</td>
                          <td className="pt-3 text-right tabular-nums">{formatCurrency(data.totals.actualCharges)}</td>
                          <td className="pt-3 text-right tabular-nums text-muted-foreground">{formatCurrency(data.totals.theoreticalCharges)}</td>
                          <td className="pt-3 text-right tabular-nums">
                            <span className={data.totals.balance < 0 ? "text-danger" : "text-success"}>
                              {data.totals.balance >= 0 ? "+" : ""}{formatCurrency(data.totals.balance)}
                            </span>
                          </td>
                          <td /><td />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Tenant detail (shown when a building is selected) */}
          {selectedBuilding && tenants && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">
                  Locataires — {selectedBuilding.name}
                </CardTitle>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/charges/categories?buildingId=${buildingId}`}>
                    <SlidersHorizontal className="h-4 w-4" />
                    Clés de répartition
                  </Link>
                </Button>
              </CardHeader>
              <CardContent>
                {tenants.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">Aucun locataire actif pour cet exercice.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-muted-foreground">
                          <th className="pb-3 text-left font-medium">Locataire</th>
                          <th className="pb-3 text-left font-medium">Lot</th>
                          <th className="pb-3 text-right font-medium">Provisions appelées</th>
                          <th className="pb-3 text-right font-medium">Provisions réglées</th>
                          <th className="pb-3 text-right font-medium">Charges allouées</th>
                          <th className="pb-3 text-right font-medium">Solde</th>
                          <th className="pb-3 text-center font-medium">Régularisation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {tenants.map((t) => (
                          <tr key={t.rowKey} className="hover:bg-muted/30 transition-colors">
                            <td className="py-2.5 pr-4">
                              <span className="font-medium">{t.tenantName}</span>
                              {(t.sharedLease || t.formerHolder) && (
                                <p className="text-xs text-muted-foreground">
                                  {t.sharedLease
                                    ? `Titulaire ${t.holderDays} jour${t.holderDays > 1 ? "s" : ""} sur l'exercice (bail partagé)`
                                    : "Titulaire de l'exercice (n'est plus titulaire du bail)"}
                                </p>
                              )}
                              {t.secondaryBuilding && (
                                <p className="text-xs text-muted-foreground">Lot secondaire : provisions et solde figurent sur l'immeuble du lot principal</p>
                              )}
                              {t.multiBuilding && (
                                <p className="text-xs text-muted-foreground">Bail sur plusieurs immeubles : charges de cet immeuble, solde du décompte tous immeubles</p>
                              )}
                            </td>
                            <td className="py-2.5 pr-4 text-muted-foreground">Lot {t.lotNumber}</td>
                            <td className="py-2.5 text-right tabular-nums">
                              {t.secondaryBuilding ? <span className="text-muted-foreground">—</span> : formatCurrency(t.totalProvisions)}
                            </td>
                            <td className="py-2.5 text-right tabular-nums text-muted-foreground">
                              {t.secondaryBuilding ? "—" : formatCurrency(t.paidProvisions)}
                            </td>
                            <td className="py-2.5 text-right tabular-nums">
                              {t.hasRegularization ? formatCurrency(t.totalChargesAllocated) : <span className="text-muted-foreground">—</span>}
                            </td>
                            <td className="py-2.5 text-right tabular-nums">
                              {t.hasRegularization && !t.secondaryBuilding ? (
                                <span className={`font-medium ${t.balance > 0 ? "text-danger" : t.balance < 0 ? "text-success" : "text-muted-foreground"}`}>
                                  {t.balance > 0 ? "+" : ""}{formatCurrency(t.balance)}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="py-2.5 text-center">
                              {t.hasRegularization ? (
                                <Badge variant={t.regularizationIsFinalized ? "success" : "secondary"} className="text-xs">
                                  {t.regularizationIsFinalized ? (
                                    <><CheckCircle className="h-3 w-3" /> Finalisée</>
                                  ) : (
                                    <><Clock className="h-3 w-3" /> Brouillon</>
                                  )}
                                </Badge>
                              ) : (
                                <Button asChild variant="ghost" size="sm" className="h-6 text-xs text-muted-foreground">
                                  <Link href={`/charges/comptes-rendus`}>
                                    Générer
                                  </Link>
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-3 text-xs text-muted-foreground">
                      Le solde est calculé sur les provisions appelées, comme la régularisation ; les provisions réglées sont indiquées pour information, d'après les règlements enregistrés à ce jour (un appel impayé reste dû au titre des loyers).
                    </p>
                    {tenants.some((t) => t.sharedLease) && (
                      <p className="mt-3 text-xs text-muted-foreground">
                        Bail partagé : charges réparties au prorata des jours de chaque titulaire, provisions appelées au nom de chacun ; le solde par titulaire peut donc différer de sa part dans la facture de régularisation, qui répartit le solde au prorata des jours.
                      </p>
                    )}
                    {tenants.some((t) => t.multiBuilding) && (
                      <p className="mt-3 text-xs text-muted-foreground">
                        Bail sur plusieurs immeubles : le solde du détail est celui du décompte, tous immeubles confondus (positif = complément dû par le locataire), alors que le solde du budget compare les provisions aux charges de cet immeuble seul ; les deux ne se recoupent donc pas.
                      </p>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
