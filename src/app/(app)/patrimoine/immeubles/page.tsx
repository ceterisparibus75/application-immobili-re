import { getBuildingList } from "@/actions/building";
import { Button } from "@/components/ui/button";
import { Plus, Upload } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { formatCurrency } from "@/lib/utils";
import { flattenSearchParams, hasActiveListFilters } from "@/lib/list-query";
import { parseBuildingListQuery } from "@/lib/lists/building-list";
import { ListPagination } from "@/components/lists/list-pagination";
import { BuildingsListToolbar } from "../_components/patrimoine-list-toolbars";
import { BuildingsViewToggle, type BuildingSummary } from "./_components/buildings-view-toggle";
import { ImmeublesEmptyState } from "./_components/immeubles-empty-state";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Immeubles" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ImmeublesPage({ searchParams }: PageProps) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const rawParams = await searchParams;
  const query = parseBuildingListQuery(rawParams);
  const current = flattenSearchParams(rawParams);
  const hasFilters = hasActiveListFilters(current);

  const list = await getBuildingList(societyId, query);
  if (!list) redirect("/societes");
  const buildings = list.data;

  // KPIs sur l'ensemble filtré (toutes pages), calculés par getBuildingList.
  const {
    buildingCount,
    totalLots,
    occupiedLots,
    occupancyPct: globalOccupancy,
    totalAnnualRent,
    totalCost: totalCostAll,
    totalVenalValue,
  } = list.kpis;

  // Sérialiser pour le composant client
  const cutoff90d = new Date();
  cutoff90d.setDate(cutoff90d.getDate() + 90);

  const buildingSummaries: BuildingSummary[] = buildings.map((building) => {
    // Occupation à la date du jour (règle des rapports, A349) : un bail qui n'a pas commencé ne compte pas.
    const occupied = building.lots.filter((l) => l.occupiedNow).length;
    const total = building.lots.length;
    const occupancyPct = total > 0 ? Math.round((occupied / total) * 100) : 0;
    const venalValue = building.propertyValuations?.[0]?.estimatedValueMid ?? null;
    const cost = building.totalCost;
    const variation = (cost > 0 && venalValue) ? Math.round(((venalValue - cost) / cost) * 1000) / 10 : null;
    const rendement = building.yieldRate !== null ? Math.round(building.yieldRate * 10) / 10 : null;
    const totalArea = building.totalArea ?? building.lots.reduce((s, l) => s + (l.area ?? 0), 0);
    const expiringLeases = building.lots
      .filter((lot) => {
        const lease = lot.leases[0];
        return lease && lease.endDate && new Date(lease.endDate) <= cutoff90d;
      })
      .map((lot) => ({
        lotName: `Lot ${lot.number}`,
        endDate: lot.leases[0]?.endDate
          ? new Date(lot.leases[0].endDate).toLocaleDateString("fr-FR")
          : null,
      }));

    return {
      id: building.id,
      name: building.name,
      city: building.city,
      buildingType: building.buildingType,
      totalArea,
      occupiedLots: occupied,
      totalLots: total,
      occupancyPct,
      annualRent: building.annualRent,
      cost,
      venalValue,
      variation,
      rendement,
      expiringSoon: expiringLeases.length > 0,
      expiringLeases,
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Immeubles</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {buildingCount} immeuble{buildingCount !== 1 ? "s" : ""}{hasFilters ? " correspondant aux critères" : ""} — {totalLots} lots — Occupation {globalOccupancy}%
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/import/en-masse?type=buildings">
              <Upload className="h-4 w-4" />
              Import CSV
            </Link>
          </Button>
          <Button asChild>
            <Link href="/patrimoine/immeubles/nouveau"><Plus className="h-4 w-4" />Nouvel immeuble
            </Link>
          </Button>
        </div>
      </div>

      {/* KPIs synthèse */}
      {buildingCount > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground font-medium">Immeubles</p>
            <p className="text-2xl font-bold tabular-nums">{buildingCount}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground font-medium">Occupation</p>
            <p className="text-2xl font-bold tabular-nums">{occupiedLots}/{totalLots} <span className="text-base font-medium text-muted-foreground">({globalOccupancy}%)</span></p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground font-medium">Revenus annuels HT</p>
            <p className="text-2xl font-bold tabular-nums">{formatCurrency(totalAnnualRent)}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground font-medium">Coût complet patrimoine</p>
            <p className="text-2xl font-bold tabular-nums">{totalCostAll > 0 ? formatCurrency(totalCostAll) : "—"}</p>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <p className="text-xs text-muted-foreground font-medium">Valeur vénale totale</p>
            <p className="text-2xl font-bold tabular-nums">{totalVenalValue > 0 ? formatCurrency(totalVenalValue) : "—"}</p>
          </div>
        </div>
      )}

      {list.total === 0 && !hasFilters ? (
        <ImmeublesEmptyState />
      ) : (
        <div className="space-y-4">
          <BuildingsListToolbar current={current} cities={list.cities} />
          {buildings.length === 0 ? (
            <div className="rounded-xl border bg-card py-12 text-center text-sm text-muted-foreground">
              Aucun immeuble ne correspond à ces critères. Modifiez la recherche ou réinitialisez les filtres.
            </div>
          ) : (
            <BuildingsViewToggle buildings={buildingSummaries} />
          )}
          <ListPagination
            pathname="/patrimoine/immeubles"
            current={current}
            total={list.total}
            page={list.page}
            pageSize={list.pageSize}
            itemLabel="immeuble"
            itemLabelPlural="immeubles"
          />
        </div>
      )}
    </div>
  );
}
