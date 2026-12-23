import { linkedExpenses } from "@/lib/charge-bank-links";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { ChargeSteps } from "./_components/charge-steps";
import { recoverableRateFor, roundMoney } from "@/actions/charge-shared";
import { getParisDateParts, toParisDayKey } from "@/lib/paris-date";
import { parisMidnight } from "@/lib/accounting-dates";
import { getChargesPaginated } from "@/actions/charge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Euro, Plus, FileUp, Receipt, BookOpen, LayoutDashboard } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { formatCurrency } from "@/lib/utils";
import { parsePaginationParams } from "@/lib/pagination";
import { prisma } from "@/lib/prisma";
import { ChargesDataTable } from "./_components/charges-data-table";
import { ExportCharges } from "@/components/exports/export-charges";
import { ChargesEmptyState } from "./_components/charges-empty-state";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Charges" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ChargesPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const resolvedParams = await searchParams;
  const pagination = parsePaginationParams(resolvedParams);

  const [{ data: charges, total }, buildings, kpis] = await Promise.all([
    getChargesPaginated(societyId, {
      page: pagination.page,
      pageSize: pagination.pageSize,
      search: pagination.search,
      sortBy: pagination.sortBy,
      sortOrder: pagination.sortOrder,
      filters: pagination.filters,
    }),
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.charge.aggregate({
      where: { societyId },
      _sum: { amount: true },
      _count: true,
    }),
  ]);

  const linked = await linkedExpenses(societyId,charges);
  const unpaidCount = await prisma.charge.count({ where: { societyId, isPaid: false } });
  const totalAmount = kpis._sum.amount ?? 0;

  // Chercher aussi les correspondances hors page et hors filtre fournisseur.
  const matches = charges.length ? await prisma.charge.findMany({
    where: { societyId, OR: charges.map(({ buildingId, amount, date }) => {
      const { year, month, day } = getParisDateParts(date);
      return { buildingId, amount, date: { gte: parisMidnight(year, month, day), lt: parisMidnight(year, month, day + 1) } };
    }) },
    select: { id: true, buildingId: true, date: true, amount: true, invoiceUrl: true },
  }) : [];
  const canMerge = matches.length > 0 && !!await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
  const key = (c: typeof matches[number]) => [c.buildingId, toParisDayKey(c.date), c.amount].join("/");
  const counts = new Map<string, Set<string>>();
  for (const match of matches) {
    const group = counts.get(key(match)) ?? new Set<string>();
    group.add(match.invoiceUrl?.startsWith("/documents?documentId=") ? match.invoiceUrl : match.id);
    counts.set(key(match), group);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Charges et refacturation</h1>
          <p className="text-muted-foreground">{total} charge{total !== 1 ? "s" : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportCharges data={charges.map((c) => ({
            description: c.description,
            amount: c.amount,
            date: new Date(c.date).toLocaleDateString("fr-FR"),
            supplierName: c.supplierName ?? "",
            category: c.category.name,
            building: c.building.name,
            isPaid: c.isPaid,
          }))} />
          <Button asChild variant="outline" size="sm">
            <Link href="/charges/bibliotheque"><BookOpen className="h-4 w-4" />Bibliothèque</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/charges/tableau-de-bord"><LayoutDashboard className="h-4 w-4" />Tableau de bord</Link>
          </Button>
          <Button asChild>
            <Link href={{ pathname: "/charges/import", query: { buildingId: pagination.filters?.buildingId } }}><FileUp className="h-4 w-4" />Importer des factures</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/charges/nouvelle"><Plus className="h-4 w-4" />Nouvelle charge</Link>
          </Button>
        </div>
      </div>

      <ChargeSteps active={0} buildingId={pagination.filters?.buildingId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Euro className="h-4 w-4 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">Dépenses · tous exercices</p>
            </div>
            <p className="text-xl font-bold">{formatCurrency(totalAmount)}</p>
            <p className="text-xs text-muted-foreground">{kpis._count} entrée{kpis._count > 1 ? "s" : ""}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Receipt className="h-4 w-4 text-danger" />
              <p className="text-xs text-muted-foreground">Fournisseurs à régler</p>
            </div>
            <p className="text-xl font-bold text-danger">{unpaidCount}</p>
            <p className="text-xs text-muted-foreground">sur {kpis._count} charge{kpis._count > 1 ? "s" : ""}</p>
          </CardContent>
        </Card>
      </div>

      <p className="text-sm text-muted-foreground">
        La part récupérable applique le taux de la catégorie. Consultez « Immeubles et lots » pour voir les montants après répartition et prorata.
        {charges.some(c => (counts.get(key(c))?.size ?? 0) > 1) && (
          <strong className="mt-1 block text-warning">Doublons possibles · Même immeuble, même date et même montant. La validation fournisseur peut avoir ajouté une charge déjà saisie. Comparez les justificatifs avant les décomptes. Toutes les lignes restent comptées.</strong>
        )}
      </p>
      {total === 0 && !pagination.search && Object.keys(pagination.filters ?? {}).length === 0 ? (
        <ChargesEmptyState hasBuildings={buildings.length > 0} />
      ) : (
        <ChargesDataTable
          charges={charges.map((c) => ({
            id: c.id,
            description: c.description,
            amount: c.amount,
            date: c.date,
            supplierName: c.supplierName,
            isPaid: c.isPaid,
            categoryName: c.category.name,
            nature: c.category.nature,
            recoverable: roundMoney(c.amount * recoverableRateFor(c.category.nature, c.category.recoverableRate)),
            matched: linked.has(c.id),
            source: c.supplierInvoice ? "Facture fournisseur" : c.statementId ? "Relevé de tiers"
              : c.invoiceUrl?.startsWith("/documents?documentId=") ? "PDF lié à la GED" : "Autre saisie",
            canMerge,
            possibleDuplicate: (counts.get(key(c))?.size ?? 0) > 1,
            buildingName: c.building.name,
          }))}
          total={total}
          page={pagination.page}
          pageSize={pagination.pageSize}
          sortBy={pagination.sortBy}
          sortOrder={pagination.sortOrder}
          search={pagination.search}
          activeFilters={pagination.filters}
          buildings={buildings}
        />
      )}
    </div>
  );
}
