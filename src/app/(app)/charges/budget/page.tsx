import { AssetCosts } from "./asset-costs";
import { ChargeSteps } from "../_components/charge-steps";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, TrendingDown, TrendingUp, Minus, ChevronRight, CheckCircle, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrency } from "@/lib/utils";
import { getChargeBudgetSummary } from "@/actions/charge-budget";
import { getTenantChargeDetail } from "@/actions/charge-tenant-detail";
import { prisma } from "@/lib/prisma";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Répartition des charges" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ChargeBudgetPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const params = await searchParams;
  const currentYear = new Date().getFullYear();
  const requestedYear = Number(params.year);
  const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= currentYear + 2 ? requestedYear : currentYear;
  const buildingId = typeof params.buildingId === "string" ? params.buildingId : undefined;

  const [result, buildings, keys, tenantDetail] = await Promise.all([
    getChargeBudgetSummary(societyId, year, buildingId),
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    buildingId ? prisma.chargeCategory.findMany({
      where: { societyId, buildingId, allocationMethod: { in: ["COMPTEUR", "PERSONNALISE"] } },
      select: { id: true, name: true },
    }) : [],
    buildingId ? getTenantChargeDetail(societyId, buildingId, year) : Promise.resolve(null),
  ]);

  const data = result.success ? result.data : null;
  const tenants = tenantDetail?.success ? tenantDetail.data : null;
  const selectedBuilding = buildingId ? buildings.find((b) => b.id === buildingId) : null;

  const years = [...new Set([year, currentYear - 2, currentYear - 1, currentYear, currentYear + 1, currentYear + 2])].sort();
  const selected = data?.buildings.find(b => b.buildingId === buildingId);
  const names = new Map<string, string[]>();
  for (const t of tenants ?? []) names.set(t.leaseId, [...(names.get(t.leaseId) ?? []), t.tenantName]);
  const lotId = typeof params.lot === "string" ? params.lot : "";
  const focusedLot = selected?.lots.find(l => l.id === lotId);
  const visibleTenants = focusedLot ? tenants?.filter(t => focusedLot.leaseIds.includes(t.leaseId)) : tenants;
  const reportsUrl = `/charges/comptes-rendus?buildingId=${buildingId}&year=${year}`;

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
          <h1 className="text-2xl font-bold tracking-tight">Répartition des charges</h1>
          <p className="text-muted-foreground">Provisions appelées vs charges récupérables par immeuble</p>
        </div>
      </div>

      <ChargeSteps active={1} year={year} buildingId={buildingId} />
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">Exercice :</span>
          <div className="flex flex-wrap gap-1">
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

      {selected && <AssetCosts building={selected} societyId={societyId} year={year} lotId={lotId} tenants={tenants ?? null}/>}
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
                <p className="text-xs text-muted-foreground">Sélectionnez un immeuble pour voir ses lots et locataires</p>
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
                        <th className="pb-3 text-right font-medium">Provisions − charges</th>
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
                              <Button asChild variant="outline" size="sm">
                                <Link href={buildUrl(year, row.buildingId) + "#lots"}>{row.lots.length} lots</Link>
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

          {selected && (
            <Card id="lots" className="scroll-mt-36">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                <CardTitle>Lots · {selected.buildingName}</CardTitle>
                <Button asChild size="sm"><Link href={reportsUrl}>Préparer les décomptes {year}</Link></Button>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">Charges imputables par lot en {year}, avant déduction des provisions. Les provisions sont déduites une seule fois par bail.</p>
                {tenantDetail && !tenantDetail.success && <p role="alert">{tenantDetail.error}</p>}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {selected.lots.map(lot => (
                    <Link href={buildUrl(year, buildingId) + (lot.id === lotId ? "" : "&lot=" + lot.id) + "#cout"}
                      className={`rounded-lg border p-4 hover:border-primary ${lot.id === lotId ? "border-primary bg-primary/5" : ""}`} key={lot.id}>
                      <div className="flex justify-between gap-2 font-semibold">
                        <span>Lot {lot.number}</span>
                        <span className="tabular-nums text-primary">{formatCurrency(lot.amount)}</span>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {lot.leaseIds.flatMap(id => names.get(id) ?? []).join(" · ") || "Aucune ventilation disponible"}
                      </p>
                    </Link>
                  ))}
                </div>
                {!selected.lots.length && <p>Aucun lot dans cet immeuble.</p>}
                {selected.unallocated !== 0 && <p className="text-sm text-warning">Dont {formatCurrency(selected.unallocated)} sans détail par lot dans les décomptes finalisés. Cette part est incluse dans le total de l’immeuble.</p>}
                {keys.length > 0 && <div className="flex flex-wrap gap-2 text-sm">Clés de répartition
                  {keys.map(k => <Link className="text-primary underline" key={k.id} href={`/charges/categories/${k.id}/cles`}>{k.name}</Link>)}
                </div>}
              </CardContent>
            </Card>
          )}
          {selectedBuilding && visibleTenants && (
            <Card id="occupants" className="scroll-mt-36">
              <CardHeader className="flex flex-row items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">
                  Locataires — {selectedBuilding.name}
                  {focusedLot && <> · Lot {focusedLot.number} <Link className="text-sm text-primary underline" href={buildUrl(year, buildingId) + "#lots"}>Tous les lots</Link></>}
                </CardTitle>
                <Button asChild size="sm"><Link href={reportsUrl}>Voir les décomptes</Link></Button>
              </CardHeader>
              <CardContent>
                {visibleTenants.some(t => t.hasRegularization && !t.regularizationIsFinalized) && <p className="mb-3 text-sm text-warning">Les lots reflètent le calcul actuel. Après toute modification des charges, recalculez les décomptes en brouillon pour actualiser les soldes ci-dessous.</p>}
                {focusedLot && <p className="mb-3 text-sm text-muted-foreground">Le tableau présente les baux liés à ce lot, avec leurs autres lots éventuels.</p>}
                {visibleTenants.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">Aucun locataire associé dans le détail disponible.</p>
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
                          <th className="pb-3 text-right font-medium">Charges − provisions</th>
                          <th className="pb-3 text-center font-medium">Régularisation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {visibleTenants.map((t) => (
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
                            <td className="py-2.5 pr-4 text-muted-foreground">{selected?.lots.filter(l => l.leaseIds.includes(t.leaseId)).map(l => l.number).join(", ") || (t.secondaryBuilding ? "—" : t.lotNumber)}</td>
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
                                  <Link href={reportsUrl}>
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
                    {visibleTenants.some((t) => t.sharedLease) && (
                      <p className="mt-3 text-xs text-muted-foreground">
                        Bail partagé : charges réparties au prorata des jours de chaque titulaire, provisions appelées au nom de chacun ; le solde par titulaire peut donc différer de sa part dans la facture de régularisation, qui répartit le solde au prorata des jours.
                      </p>
                    )}
                    {visibleTenants.some((t) => t.multiBuilding) && (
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
