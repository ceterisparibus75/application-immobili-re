import { InvoiceMatchPreview } from "./_components/invoice-match-preview";
import { requirePageSocietyAccess } from "@/lib/active-society";
// Rattrapage des quittances manquantes (PDF + email par lot de 15).
export const maxDuration = 120;

import { Suspense } from "react";
import { getFacturationOverview, getInvoiceList } from "@/actions/invoice";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  Clock,
  Euro,
  FilePlus2,
  Mail,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, isSecurityDepositInvoice, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { FacturationTabs } from "./_components/facturation-tabs";
import { getInvoicesWithFailedDelivery } from "@/lib/failed-deliveries";
import { formatCurrencyAmountFr } from "@/lib/invoice-kpis";
import {
  buildListHref,
  flattenSearchParams,
  hasActiveListFilters,
  periodPresets,
} from "@/lib/list-query";
import { INVOICE_QUEUE_LIMIT, parseInvoiceListQuery, type InvoiceRegister } from "@/lib/lists/invoice-list";
import { InvoicesList } from "./_components/invoices-list";
import { InvoiceRegisterToolbar } from "./_components/invoice-register-toolbar";
import { ListPagination } from "@/components/lists/list-pagination";

export const metadata = { title: "Facturation" };

type FacturationTab = "a-traiter" | "brouillons" | "factures" | "relances" | "quittances";

interface PageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function parseFacturationTab(value: string | string[] | undefined): FacturationTab {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === "factures") return "factures";
  if (raw === "brouillons") return "brouillons";
  if (raw === "a-envoyer" || raw === "envoi") return "a-traiter";
  if (raw === "relances" || raw === "en-retard" || raw === "retard") return "relances";
  if (raw === "quittances") return "quittances";
  return "a-traiter";
}

/**
 * File des relances (onglet Relances, carte « Retards ») et carte « Impayés ».
 * Règle unique des impayés échus (src/lib/invoice-unpaid.ts), comme la page Relances :
 * statuts émis non soldés, reste dû net des paiements et des avoirs émis, LITIGIEUX écarté
 * de la relance. Les dépôts de garantie restent dans la file (relançables, ligne propre)
 * mais jamais dans le montant « Impayés » (décision du 15/12/2026).
 */
async function getOverdueInvoices(societyId: string) {
  const rows = await prisma.invoice.findMany({
    where: unpaidInvoiceWhere({ societyId, overdueAt: new Date(), excludeStatuses: ["LITIGIEUX"], deposits: "include" }),
    select: {
      ...INVOICE_REMAINING_DUE_SELECT,
      id: true,
      invoiceNumber: true,
      invoiceType: true,
      status: true,
      dueDate: true,
      lease: {
        select: {
          tenant: {
            select: {
              entityType: true,
              companyName: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      },
    },
    orderBy: { dueDate: "asc" },
  });
  const queue = rows
    .map((row) => ({
      id: row.id,
      invoiceNumber: row.invoiceNumber,
      invoiceType: row.invoiceType,
      totalTTC: row.totalTTC,
      dueDate: row.dueDate,
      lease: row.lease,
      // Relance : base « locataire » (TTC), comme la page Relances.
      remaining: invoiceRemainingDue(row, { basis: "locataire" }),
      unpaid: isSecurityDepositInvoice(row.invoiceType) ? 0 : invoiceRemainingDue(row),
      // Montant « Impayés » différent du TTC locataire : facture en gestion pour compte de tiers.
      netOfManager: row.isThirdPartyManaged === true && typeof row.expectedNetAmount === "number",
    }))
    .filter((row) => row.remaining > UNPAID_EPSILON);
  const unpaid = queue.filter((row) => row.unpaid > UNPAID_EPSILON);
  return {
    queue,
    unpaidCount: unpaid.length,
    unpaidTotal: Math.round(unpaid.reduce((sum, row) => sum + row.unpaid, 0) * 100) / 100,
    // Lu sur les factures déjà chargées (aucune requête de plus) : mention affichée
    // seulement si au moins un impayé est compté net des honoraires du mandataire.
    unpaidIncludesThirdParty: unpaid.some((row) => row.netOfManager),
  };
}

export default async function FacturationPage({ searchParams }: PageProps) {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"), { module: "facturation", permission: "read" });

  const resolvedSearchParams = (await searchParams) ?? {};
  const initialTab = parseFacturationTab(resolvedSearchParams.tab);
  const register: InvoiceRegister | null =
    initialTab === "factures" || initialTab === "quittances" ? initialTab : null;
  const listQuery = parseInvoiceListQuery(resolvedSearchParams);
  const current = flattenSearchParams(resolvedSearchParams);

  const [overview, overdue, failedDeliveries, registerList, registerUnfilteredCount, buildings] =
    await Promise.all([
      getFacturationOverview(societyId),
      getOverdueInvoices(societyId),
      getInvoicesWithFailedDelivery(societyId),
      register ? getInvoiceList(societyId, register, listQuery) : null,
      register
        ? prisma.invoice.count({
            where: {
              societyId,
              status: { not: "BROUILLON" },
              invoiceType: register === "quittances" ? "QUITTANCE" : { not: "QUITTANCE" },
            },
          })
        : 0,
      register
        ? prisma.building.findMany({
            where: { societyId },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
          })
        : [],
    ]);
  if (!overview) redirect("/societes");

  const { invoiceCount, totalTTC, drafts: brouillons, draftsCount, toSend, toSendCount, toSendKpiCount } = overview;
  // « Impayés » : règle unique, hors dépôts de garantie (suivis à part sur le tableau de bord).
  const overdueInvoices = overdue.queue;
  const overdueTotal = overdue.unpaidTotal;

  const registerHasFilters = hasActiveListFilters(current, ["tab"]);
  const registerContent =
    register && registerList ? (
      <InvoicesList
        invoices={registerList.data}
        title={register === "factures" ? "Registre des factures" : "Registre des quittances"}
        itemLabel={register === "factures" ? "facture" : "quittance"}
        itemLabelPlural={register === "factures" ? "factures" : "quittances"}
        enableBulkDownload
        creditNoteSocietyId={register === "factures" ? societyId : undefined}
        server={{
          total: registerList.total,
          totalTTC: registerList.totalTTC,
          hasFilters: registerHasFilters,
          resetHref: buildListHref("/facturation", { tab: register }, {}),
          toolbar: (
            <InvoiceRegisterToolbar
              societyId={societyId}
              register={register}
              current={current}
              buildings={buildings.map((b) => ({ value: b.id, label: b.name }))}
              periodPresets={periodPresets()}
            />
          ),
          pagination: (
            <ListPagination
              pathname="/facturation"
              current={current}
              total={registerList.total}
              page={registerList.page}
              pageSize={registerList.pageSize}
              itemLabel={register === "factures" ? "facture" : "quittance"}
              itemLabelPlural={register === "factures" ? "factures" : "quittances"}
            />
          ),
        }}
      />
    ) : null;

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Facturation</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {invoiceCount} facture{invoiceCount !== 1 ? "s" : ""}{" · "}Suivi complet
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href="/facturation/facturier">Facturier achats et ventes</Link>
          </Button>
          <Button asChild>
            <Link href="/facturation/generer">
              <Zap className="h-4 w-4" />
              Générer les appels de loyers
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/facturation/nouvelle">
              <FilePlus2 className="h-4 w-4" />
              Facture ponctuelle
            </Link>
          </Button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border/60 bg-gradient-to-br from-info-soft/80 to-card dark:to-card p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-info/10 flex items-center justify-center shrink-0">
              <Euro className="h-5 w-5 text-info" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{formatCurrencyAmountFr(totalTTC)}</p>
              <p className="text-xs text-muted-foreground">Total TTC facturé</p>
            </div>
          </div>
        </div>
        <Link
          href="/facturation?tab=relances"
          className="rounded-xl border border-border/60 bg-gradient-to-br from-danger-soft/80 to-card p-5 shadow-sm transition-colors hover:bg-accent/30"
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-danger-soft flex items-center justify-center shrink-0">
              <AlertTriangle className="h-5 w-5 text-danger" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums text-danger">
                {formatCurrencyAmountFr(overdueTotal)}
              </p>
              <p className="text-xs text-muted-foreground">
                Impayés ({overdue.unpaidCount}) — restant dû
              </p>
              {overdue.unpaidIncludesThirdParty && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Montant dû au bailleur, net des honoraires du mandataire pour les biens en gestion pour compte de tiers
                </p>
              )}
            </div>
          </div>
        </Link>
        <Link
          href="/facturation#a-envoyer"
          className={`rounded-xl border border-border/60 bg-gradient-to-br from-warning-soft/80 to-card p-5 shadow-sm transition-colors ${
            toSendKpiCount > 0 ? "hover:bg-accent/30" : "opacity-60"
          } dark:to-card`}
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-warning/10 flex items-center justify-center shrink-0">
              <Mail className="h-5 w-5 text-warning" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{toSendKpiCount}</p>
              <p className="text-xs text-muted-foreground">À envoyer (validées)</p>
            </div>
          </div>
        </Link>
        <Link
          href="/facturation?tab=brouillons"
          className="rounded-xl border border-border/60 bg-gradient-to-br from-highlight-soft/80 to-card p-5 shadow-sm transition-colors hover:bg-accent/30 dark:to-card"
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-highlight/10 flex items-center justify-center shrink-0">
              <Clock className="h-5 w-5 text-highlight" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{draftsCount}</p>
              <p className="text-xs text-muted-foreground">Brouillons à valider</p>
            </div>
          </div>
        </Link>
      </div>

      {(draftsCount > brouillons.length || toSendCount > toSend.length) && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft px-4 py-3 text-sm text-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            Files de travail volumineuses : seules les {INVOICE_QUEUE_LIMIT} premières factures de chaque file
            (brouillons, à envoyer) sont chargées ici. Traitez-les par lots ; les compteurs portent sur la totalité.
          </p>
        </div>
      )}

      <InvoiceMatchPreview key={societyId} />
      {/* Tabs: À traiter | Brouillons | Factures | Relances | Quittances */}
      <Suspense fallback={<div className="h-96 animate-pulse rounded-lg bg-muted" />}>
        <FacturationTabs
          initialTab={initialTab}
          invoicesToSend={toSend}
          invoicesToSendCount={toSendCount}
          brouillons={brouillons}
          brouillonsCount={draftsCount}
          register={registerContent}
          registerUnfilteredCount={registerUnfilteredCount}
          overdueInvoices={overdueInvoices}
          societyId={societyId}
          overdueCount={overdueInvoices.length}
          failedDeliveries={failedDeliveries.map((d) => ({
            ...d,
            failedAt: d.failedAt.toISOString(),
          }))}
        />
      </Suspense>
    </div>
  );
}
