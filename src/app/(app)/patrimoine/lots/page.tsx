import { getLotList } from "@/actions/lot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { LotType, LotStatus, PaymentFrequency } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { flattenSearchParams, hasActiveListFilters } from "@/lib/list-query";
import {
  LOT_STATUS_LABELS as SHARED_LOT_STATUS_LABELS,
  LOT_TYPE_LABELS as SHARED_LOT_TYPE_LABELS,
  parseLotListQuery,
} from "@/lib/lists/lot-list";
import { ListPagination } from "@/components/lists/list-pagination";
import { LotsListToolbar } from "../_components/patrimoine-list-toolbars";
import { LotsEmptyState } from "./_components/lots-empty-state";
import { Upload } from "lucide-react";
import { requirePageSocietyAccess } from "@/lib/active-society";

const FREQUENCY_SHORT: Record<PaymentFrequency, string> = {
  MENSUEL: "€/mois",
  TRIMESTRIEL: "€/trim.",
  SEMESTRIEL: "€/sem.",
  ANNUEL: "€/an",
};

export const metadata = { title: "Lots" };

const LOT_TYPE_LABELS: Record<LotType, string> = SHARED_LOT_TYPE_LABELS;

const LOT_STATUS_LABELS: Record<LotStatus, string> = SHARED_LOT_STATUS_LABELS;

const LOT_STATUS_VARIANTS: Record<
  LotStatus,
  "success" | "secondary" | "warning" | "default"
> = {
  VACANT: "secondary",
  OCCUPE: "success",
  EN_TRAVAUX: "warning",
  RESERVE: "default",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LotsPage({ searchParams }: PageProps) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) {
    redirect("/societes");
  }

  const rawParams = await searchParams;
  const query = parseLotListQuery(rawParams);
  const current = flattenSearchParams(rawParams);
  const hasFilters = hasActiveListFilters(current);

  const [list, buildings] = await Promise.all([
    getLotList(societyId, query),
    prisma.building.findMany({ where: { societyId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  if (!list) redirect("/societes");
  const lots = list.data;
  const statusSummary = (Object.keys(LOT_STATUS_LABELS) as LotStatus[])
    .filter((status) => (list.statusCounts[status] ?? 0) > 0)
    .map((status) => {
      const count = list.statusCounts[status] ?? 0;
      const label = LOT_STATUS_LABELS[status].toLowerCase();
      return `${count} ${count > 1 && !label.endsWith("x") ? `${label}s` : label}`;
    })
    .join(" · ");

  // Grouper la page par immeuble (ordre de première apparition : le tri choisi est conservé)
  const byBuilding = lots.reduce<
    Record<string, { building: { id: string; name: string; city: string }; lots: typeof lots }>
  >((acc, lot) => {
    const bId = lot.building.id;
    if (!acc[bId]) {
      acc[bId] = { building: lot.building, lots: [] };
    }
    acc[bId]!.lots.push(lot);
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Lots</h1>
          <p className="text-muted-foreground">
            {list.total} lot{list.total !== 1 ? "s" : ""}{hasFilters ? " correspondant aux critères" : " au total"}
            {statusSummary && <span className="ml-1.5">· {statusSummary}</span>}
          </p>
        </div>
        <Button variant="outline" asChild>
          <Link href="/import/en-masse?type=lots">
            <Upload className="h-4 w-4" />
            Import CSV
          </Link>
        </Button>
      </div>

      {list.total === 0 && !hasFilters ? (
        <LotsEmptyState />
      ) : (
        <div className="space-y-6">
          <LotsListToolbar current={current} buildings={buildings.map((b) => ({ value: b.id, label: b.name }))} />
          {lots.length === 0 && (
            <div className="rounded-xl border bg-card py-12 text-center text-sm text-muted-foreground">
              Aucun lot ne correspond à ces critères. Modifiez la recherche ou réinitialisez les filtres.
            </div>
          )}
          {Object.values(byBuilding).map(({ building, lots: buildingLots }) => (
            <Card key={building.id}>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">
                    <Link
                      href={`/patrimoine/immeubles/${building.id}`}
                      className="hover:text-primary transition-colors"
                    >
                      {building.name}
                    </Link>
                  </CardTitle>
                  <span className="text-sm text-muted-foreground">
                    {building.city}
                  </span>
                </div>
              </CardHeader>
              <CardContent>
                <div className="divide-y">
                  {buildingLots.map((lot) => (
                    <Link
                      key={lot.id}
                      href={`/patrimoine/immeubles/${building.id}/lots/${lot.id}`}
                      className="flex items-center justify-between py-3 px-2 hover:bg-accent/50 rounded-md transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-medium w-16">
                          Lot {lot.number}
                        </span>
                        <Badge variant="outline">
                          {LOT_TYPE_LABELS[lot.lotType]}
                        </Badge>
                        {lot.floor && (
                          <span className="text-xs text-muted-foreground">
                            Étage {lot.floor}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-4 text-sm">
                        <span className="text-muted-foreground">
                          {lot.area} m²
                        </span>
                        {lot.leases[0]?.currentRentHT ? (
                          <span className="font-medium">
                            {lot.leases[0].currentRentHT.toLocaleString("fr-FR")} {FREQUENCY_SHORT[lot.leases[0].paymentFrequency as PaymentFrequency] ?? "€/mois"}
                          </span>
                        ) : lot.currentRent ? (
                          <span className="font-medium">
                            {lot.currentRent.toLocaleString("fr-FR")} €/mois
                          </span>
                        ) : null}
                        <Badge variant={LOT_STATUS_VARIANTS[lot.status]}>
                          {LOT_STATUS_LABELS[lot.status]}
                        </Badge>
                      </div>
                    </Link>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
          <ListPagination
            pathname="/patrimoine/lots"
            current={current}
            total={list.total}
            page={list.page}
            pageSize={list.pageSize}
            itemLabel="lot"
            itemLabelPlural="lots"
          />
        </div>
      )}
    </div>
  );
}
