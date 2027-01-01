import { getLeaseList } from "@/actions/lease";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileText, Plus, Upload } from "lucide-react";
import { monthlyEquivalent } from "@/lib/lease-periodicity";
import { RememberList } from "@/components/baux/list-return";
import Link from "next/link";
import { ExportBaux } from "@/components/exports/export-baux";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { LeaseType, LeaseDestination, TenantEntityType } from "@/generated/prisma/client";
import { LEASE_STATUS_LABELS, LEASE_STATUS_VARIANTS } from "@/lib/labels/lease-status";
import { BauxViewToggle, type BuildingGroupSummary, type LeaseSummary } from "./_components/baux-view-toggle";
import { getLeasesIndexationStatus } from "@/actions/rent-revision-list";
import type { LeaseIndexationListStatus } from "@/lib/revision-list-status";
import { rentInForce } from "@/lib/rent-in-force";
import { prisma } from "@/lib/prisma";
import { flattenSearchParams, hasActiveListFilters } from "@/lib/list-query";
import { LEASE_TYPE_LABELS, parseLeaseListQuery } from "@/lib/lists/lease-list";
import { ListPagination } from "@/components/lists/list-pagination";
import { BauxListToolbar } from "./_components/baux-list-toolbar";
import type { ValidatedRevisionLike } from "@/lib/rent-period";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getLeaseTermStatus, naturalPersonLessorOf } from "@/lib/lease-term";

export const metadata = { title: "Gestion des baux" };

function NewLeaseMenu({ align = "end" }: { align?: "start" | "center" | "end" }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ size: "sm" })}>
        <Plus className="h-4 w-4" />
        Nouveau bail
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-80">
        <DropdownMenuItem asChild>
          <Link href="/baux/nouveau/rapide" className="flex flex-col items-start gap-1">
            <span className="font-medium">Bail rapide</span>
            <span className="text-xs text-muted-foreground">
              Lot et locataire existants — renseignez les conditions et créez le bail.
            </span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/baux/import" className="flex flex-col items-start gap-1">
            <span className="font-medium">Import depuis un PDF</span>
            <span className="text-xs text-muted-foreground">
              L&apos;IA analyse le bail signé et prérempli les données automatiquement.
            </span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/baux/nouveau/complet" className="flex flex-col items-start gap-1">
            <span className="font-medium">Bail complet</span>
            <span className="text-xs text-muted-foreground">
              Créer immeuble, lot et locataire en même temps que le bail.
            </span>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}


const TYPE_LABELS: Record<LeaseType, string> = LEASE_TYPE_LABELS;

const DESTINATION_LABELS: Record<LeaseDestination, string> = {
  HABITATION: "Habitation",
  BUREAU: "Bureau",
  COMMERCE: "Commerce",
  ACTIVITE: "Activité",
  ENTREPOT: "Entrepôt",
  INDUSTRIEL: "Industriel",
  PROFESSIONNEL: "Professionnel",
  MIXTE: "Mixte",
  PARKING: "Parking",
  TERRAIN: "Terrain",
  AGRICOLE: "Agricole",
  HOTELLERIE: "Hôtellerie",
  EQUIPEMENT: "Équipement",
  AUTRE: "Autre",
};

function tenantName(t: {
  entityType: TenantEntityType;
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? "—")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "—";
}

type Lease = NonNullable<Awaited<ReturnType<typeof getLeaseList>>>["data"][number];

interface BuildingGroup {
  buildingId: string;
  buildingName: string;
  buildingCity: string;
  leases: Lease[];
}

function groupByBuilding(leases: Lease[]): BuildingGroup[] {
  const map = new Map<string, BuildingGroup>();

  for (const lease of leases) {
    const b = lease.lot.building;
    let group = map.get(b.id);
    if (!group) {
      group = {
        buildingId: b.id,
        buildingName: b.name,
        buildingCity: `${b.postalCode} ${b.city}`,
        leases: [],
      };
      map.set(b.id, group);
    }
    group.leases.push(lease);
  }

  // Ordre de première apparition : le tri choisi (tri d'URL, appliqué en base) est conservé.
  return Array.from(map.values());
}

/** Révisions validées à effet futur, par bail (loyer en vigueur). */
type FutureRevisions = Map<string, ValidatedRevisionLike[]>;

/** Loyer en vigueur aujourd'hui : une révision validée en avance n'apparaît qu'à sa date d'effet. */
function leaseRentInForce(lease: Lease, future: FutureRevisions): number {
  return rentInForce({ currentRentHT: lease.currentRentHT, rentRevisions: future.get(lease.id) });
}

function formatCurrency(amount: number): string {
  return amount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type IndexationStatuses = Record<string, LeaseIndexationListStatus>;

/** Statut issu du service unique ; baux non suivis (inactifs, sans clause) : neutre. */
function indexationStatusFor(lease: Lease, statuses: IndexationStatuses): LeaseIndexationListStatus {
  const status = statuses[lease.id];
  if (status) return status;
  if (!lease.indexType) return { key: "NOT_INDEXED", label: "Non indexé", detail: null, title: null, variant: "none" };
  if (lease.status !== "EN_COURS") return { key: "INACTIVE", label: "Bail inactif", detail: null, title: null, variant: "none" };
  return { key: "BLOCKED", label: "À vérifier", detail: null, title: "Statut d'indexation indisponible", variant: "missing" };
}

function toLeaseSummary(lease: Lease, statuses: IndexationStatuses, future: FutureRevisions): LeaseSummary {
  const idx = indexationStatusFor(lease, statuses);
  // B11 : bail échu sans congé → reconduit / prolongé tacitement, toujours en cours.
  const term = getLeaseTermStatus({ ...lease, naturalPersonLessor: naturalPersonLessorOf(lease) });
  const termEnd = term.currentTermEnd ?? lease.endDate;
  return {
    id: lease.id,
    tenantName: tenantName(lease.tenant),
    lotNumbers:
      lease.leaseLots.length > 1
        ? `Lots ${lease.leaseLots.map((ll) => ll.lot.number).join(", ")}`
        : `Lot ${lease.lot.number}`,
    destination: lease.destination
      ? (DESTINATION_LABELS[lease.destination as LeaseDestination] ?? lease.destination)
      : null,
    buildingName: lease.lot.building.name,
    buildingCity: `${lease.lot.building.postalCode} ${lease.lot.building.city}`,
    currentRentHT: leaseRentInForce(lease, future),
    paymentFrequency: lease.paymentFrequency,
    startDate: lease.startDate.toISOString(),
    endDate: termEnd ? termEnd.toISOString() : lease.startDate.toISOString(),
    termLabel: term.shortLabel,
    termDetail: term.detail,
    termIndefinite: term.regime === "PROLONGATION" || term.regime === "REQUALIFICATION",
    status: lease.status,
    statusLabel: LEASE_STATUS_LABELS[lease.status],
    statusVariant: LEASE_STATUS_VARIANTS[lease.status],
    leaseTypeLabel: TYPE_LABELS[lease.leaseType],
    isThirdPartyManaged: lease.isThirdPartyManaged,
    indexationStatus: idx.variant,
    indexationLabel: idx.label,
    indexationDetail: idx.detail,
    indexationTitle: idx.title,
  };
}

function toBuildingGroupSummaries(
  groups: BuildingGroup[],
  statuses: IndexationStatuses,
  future: FutureRevisions,
): BuildingGroupSummary[] {
  return groups.map((g) => ({
    buildingId: g.buildingId,
    buildingName: g.buildingName,
    buildingCity: g.buildingCity,
    leases: g.leases.map((l) => toLeaseSummary(l, statuses, future)),
  }));
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function BauxPage({ searchParams }: PageProps) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const rawParams = await searchParams;
  const query = parseLeaseListQuery(rawParams);
  const current = flattenSearchParams(rawParams);
  const hasFilters = hasActiveListFilters(current);

  const [list, indexationResult, buildings] = await Promise.all([
    getLeaseList(societyId, query),
    getLeasesIndexationStatus(societyId),
    prisma.building.findMany({ where: { societyId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  if (!list) redirect("/societes");
  const leases = list.data;
  const indexationStatuses: IndexationStatuses =
    indexationResult.success && indexationResult.data ? indexationResult.data : {};
  const futureRevisions: FutureRevisions = list.futureRevisions;

  const actifs = leases.filter((l) => l.status === "EN_COURS");
  const autres = leases.filter((l) => l.status !== "EN_COURS");

  const actifsGrouped = groupByBuilding(actifs);
  const autresGrouped = groupByBuilding(autres);

  // Indicateurs sur l'ensemble filtré (toutes pages), calculés par getLeaseList.
  const totalMensuel = list.totalMensuel;
  const activeCount = list.activeCount;

  const actifsGroupedSummary = toBuildingGroupSummaries(actifsGrouped, indexationStatuses, futureRevisions);
  const autresGroupedSummary = toBuildingGroupSummaries(autresGrouped, indexationStatuses, futureRevisions);

  return (
    <div className="space-y-6">
      <RememberList societyId={societyId} query={new URLSearchParams(current).toString()}/>
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Gestion des baux</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {list.total} {list.total > 1 ? "baux" : "bail"}{hasFilters ? " correspondant aux critères" : ""} · {activeCount}{" "}
            {activeCount > 1 ? "actifs" : "actif"}
            {activeCount > 0 && (
              <span className="ml-1.5">· {formatCurrency(totalMensuel)} &euro; HT/mois</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link className="text-sm underline" href="/baux/revue">Revue des pièces et charges</Link>
          <ExportBaux key={JSON.stringify([societyId,current,list.total])} total={list.total} societyId={societyId} current={current} />
          <Button variant="outline" size="sm" asChild>
            <Link href="/baux/import">
              <Upload className="h-4 w-4" />
              Import bail PDF
            </Link>
          </Button>
          <NewLeaseMenu />
        </div>
      </div>

      {list.total === 0 && !hasFilters ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/8 mb-4">
              <FileText className="h-7 w-7 text-primary" />
            </div>
            <h3 className="text-lg font-semibold mb-1">Aucun bail</h3>
            <p className="text-sm text-muted-foreground text-center max-w-md mb-5">
              Créez votre premier bail depuis un lot et un locataire existants, ou importez un bail signé pour préremplir les données.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" asChild>
                <Link href="/baux/import">
                  <Upload className="h-4 w-4" />
                  Import bail PDF
                </Link>
              </Button>
              <NewLeaseMenu align="center" />
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <BauxListToolbar current={current} buildings={buildings.map((b) => ({ value: b.id, label: b.name }))} />
          {leases.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                Aucun bail ne correspond à ces critères. Modifiez la recherche ou réinitialisez les filtres.
              </CardContent>
            </Card>
          ) : query.sort==="mensuel" ? (
            <ol className="divide-y rounded-xl border bg-card">
              {leases.map(l=><li key={l.id}><Link className="flex flex-wrap justify-between gap-2 p-4 hover:bg-muted" href={`/baux/${l.id}`}>
                <span>{l.leaseNumber} · {tenantName(l.tenant)} · {l.lot.building.name} · {l.status}</span>
                <strong>{monthlyEquivalent(leaseRentInForce(l,futureRevisions),l.paymentFrequency).toLocaleString("fr-FR",{style:"currency",currency:"EUR"})} HT/mois</strong>
              </Link></li>)}
            </ol>
          ) : (
            <BauxViewToggle
              actifsGrouped={actifsGroupedSummary}
              autresGrouped={autresGroupedSummary}
              totalMensuel={totalMensuel}
              activeCount={activeCount}
            />
          )}
          <ListPagination
            pathname="/baux"
            current={current}
            total={list.total}
            page={list.page}
            pageSize={list.pageSize}
            itemLabel="bail"
            itemLabelPlural="baux"
          />
        </div>
      )}
    </div>
  );
}
