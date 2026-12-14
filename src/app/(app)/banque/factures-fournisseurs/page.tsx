import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate } from "@/lib/utils";
import { parsePaginationParams } from "@/lib/pagination";
import { prisma } from "@/lib/prisma";
import { getSupplierPaymentDashboard } from "@/actions/supplier-invoice";
import {
  buildPrepareSupplierPaymentsHref,
  buildSupplierInvoicesHref,
} from "@/lib/supplier-invoice-url";
import {
  FileText,
  Plus,
  Clock,
  CheckCircle2,
  Euro,
  Eye,
  AlertCircle,
} from "lucide-react";
import { SupplierInvoicesFilters } from "./_components/supplier-invoices-filters";
import { SupplierInvoicesEmptyState } from "./_components/supplier-invoices-empty-state";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Factures fournisseurs" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const STATUS_LABELS: Record<string, string> = {
  PENDING_REVIEW: "À valider",
  VALIDATED: "Validée",
  REJECTED: "Rejetée",
  PAID: "Payée",
  ARCHIVED: "Archivée",
};

const STATUS_VARIANTS: Record<
  string,
  "warning" | "default" | "secondary" | "success" | "destructive" | "outline"
> = {
  PENDING_REVIEW: "warning",
  VALIDATED: "default",
  REJECTED: "secondary",
  PAID: "success",
  ARCHIVED: "secondary",
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: "À exécuter",
  SUBMITTED: "Soumis",
  CONFIRMED: "Confirmé",
  FAILED: "Échec",
  CANCELLED: "Annulé",
};

export default async function FacturesFournisseursPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const resolvedParams = await searchParams;
  const pagination = parsePaginationParams(resolvedParams);
  const statusFilter =
    typeof resolvedParams.status === "string" ? resolvedParams.status : undefined;
  const bankAccountIdsFilter =
    typeof resolvedParams.bankAccountIds === "string"
      ? resolvedParams.bankAccountIds.split(",").filter(Boolean)
      : [];

  const page = pagination.page;
  const pageSize = pagination.pageSize;
  const skip = (page - 1) * pageSize;

  const where: Record<string, unknown> = { societyId };
  if (statusFilter) where.status = statusFilter;
  if (bankAccountIdsFilter.length > 0) where.bankAccountId = { in: bankAccountIdsFilter };
  if (pagination.search) {
    const q = pagination.search;
    where.OR = [
      { supplierName: { contains: q, mode: "insensitive" } },
      { invoiceNumber: { contains: q, mode: "insensitive" } },
    ];
  }

  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [invoices, total, kpis, paymentDashboard] = await Promise.all([
    prisma.supplierInvoice.findMany({
      where,
      include: {
        building: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: pageSize,
    }),
    prisma.supplierInvoice.count({ where }),
    Promise.all([
      prisma.supplierInvoice.count({ where: { societyId } }),
      prisma.supplierInvoice.count({ where: { societyId, status: "PENDING_REVIEW" } }),
      prisma.supplierInvoice.count({
        where: { societyId, status: "VALIDATED", createdAt: { gte: startOfMonth } },
      }),
    ]),
    getSupplierPaymentDashboard(societyId, now, { bankAccountIds: bankAccountIdsFilter }),
  ]);

  const [totalCount, pendingCount, validatedThisMonth] = kpis;

  const isEmpty = total === 0 && !pagination.search && !statusFilter;
  const buildPageHref = (targetPage: number) =>
    buildSupplierInvoicesHref({
      page: targetPage,
      status: statusFilter,
      search: pagination.search,
      bankAccountIds: bankAccountIdsFilter,
    });

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
            Factures fournisseurs
          </h1>
          <p className="text-muted-foreground">
            {totalCount} facture{totalCount !== 1 ? "s" : ""} reçue{totalCount !== 1 ? "s" : ""}
          </p>
        </div>
        <Link href="/banque/factures-fournisseurs/nouveau">
          <Button className="gap-1.5">
            <Plus className="h-4 w-4" />
            Importer des factures
          </Button>
        </Link>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">Total reçues</p>
            </div>
            <p className="text-xl font-bold text-[var(--color-brand-deep)]">{totalCount}</p>
            <p className="text-xs text-muted-foreground">toutes périodes</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="h-4 w-4 text-[var(--color-status-caution)]" />
              <p className="text-xs text-muted-foreground">En attente de validation</p>
            </div>
            <p className="text-xl font-bold text-[var(--color-status-caution)]">{pendingCount}</p>
            <p className="text-xs text-muted-foreground">à traiter</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="h-4 w-4 text-[var(--color-status-positive)]" />
              <p className="text-xs text-muted-foreground">Validées à payer</p>
            </div>
            <p className="text-xl font-bold text-[var(--color-status-positive)]">
              {paymentDashboard.totalToPayCount}
            </p>
            <p className="text-xs text-muted-foreground">
              {formatCurrency(paymentDashboard.totalToPayAmount)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Euro className="h-4 w-4 text-[var(--color-status-negative)]" />
              <p className="text-xs text-muted-foreground">Échéances en retard</p>
            </div>
            <p className="text-xl font-bold text-[var(--color-status-negative)]">
              {paymentDashboard.overdueCount}
            </p>
            <p className="text-xs text-muted-foreground">{formatCurrency(paymentDashboard.overdueAmount)}</p>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 px-4 py-3">
        <div>
          <p className="text-sm font-medium text-[var(--color-brand-deep)]">File de paiement fournisseurs</p>
          <p className="text-xs text-muted-foreground">
            {paymentDashboard.dueSoonCount} échéance(s) à 7 jours, {paymentDashboard.submittedCount} paiement(s) soumis. {validatedThisMonth} facture(s) validée(s) ce mois.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={buildPrepareSupplierPaymentsHref(bankAccountIdsFilter)}>
            <Button variant="outline" size="sm">Préparer les paiements</Button>
          </Link>
          <Link href="/banque/controle-comptable">
            <Button variant="ghost" size="sm">Contrôle comptable</Button>
          </Link>
        </div>
      </div>

      {/* Filtres */}
      <SupplierInvoicesFilters
        currentSearch={pagination.search}
        currentStatus={statusFilter}
      />

      {/* Contenu */}
      {isEmpty ? (
        <SupplierInvoicesEmptyState />
      ) : (
        <>
          {/* Tableau */}
          <Card>
            <CardContent className="p-0">
              {invoices.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <AlertCircle className="h-8 w-8 text-muted-foreground mb-3" />
                  <p className="text-sm text-muted-foreground">
                    Aucune facture ne correspond aux filtres sélectionnés.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border/60 bg-muted/40">
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Date réception
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Fournisseur
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          N° facture
                        </th>
                        <th className="text-right font-medium text-muted-foreground px-4 py-3">
                          Montant TTC
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Échéance
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Immeuble
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Statut
                        </th>
                        <th className="text-left font-medium text-muted-foreground px-4 py-3">
                          Paiement
                        </th>
                        <th className="text-right font-medium text-muted-foreground px-4 py-3">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/40">
                      {invoices.map((invoice) => (
                        <tr
                          key={invoice.id}
                          className="hover:bg-muted/30 transition-colors"
                        >
                          <td className="px-4 py-3 text-muted-foreground">
                            {formatDate(invoice.createdAt)}
                          </td>
                          <td className="px-4 py-3 font-medium text-[var(--color-brand-deep)]">
                            {invoice.supplierName ?? (
                              <span className="text-muted-foreground italic">Inconnu</span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                            {invoice.invoiceNumber ?? "—"}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">
                            {invoice.amountTTC != null
                              ? formatCurrency(invoice.amountTTC)
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {invoice.dueDate ? formatDate(invoice.dueDate) : "—"}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {invoice.building?.name ?? "—"}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={STATUS_VARIANTS[invoice.status] ?? "outline"}>
                              {STATUS_LABELS[invoice.status] ?? invoice.status}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {invoice.paymentStatus
                              ? PAYMENT_STATUS_LABELS[invoice.paymentStatus] ?? invoice.paymentStatus
                              : "Non soumis"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Link href={`/banque/factures-fournisseurs/${invoice.id}`}>
                              <Button variant="ghost" size="sm" className="gap-1.5 h-7 text-xs">
                                <Eye className="h-3.5 w-3.5" />
                                Voir
                              </Button>
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Pagination */}
          {total > pageSize && (
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <p>
                {skip + 1}–{Math.min(skip + pageSize, total)} sur {total} facture
                {total !== 1 ? "s" : ""}
              </p>
              <div className="flex gap-2">
                {page > 1 && (
                  <Link href={buildPageHref(page - 1)}>
                    <Button variant="outline" size="sm">
                      Précédent
                    </Button>
                  </Link>
                )}
                {skip + pageSize < total && (
                  <Link href={buildPageHref(page + 1)}>
                    <Button variant="outline" size="sm">
                      Suivant
                    </Button>
                  </Link>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
