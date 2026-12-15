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
import { getFullSession } from "@/lib/auth-session";
import { requireSocietyAccess } from "@/lib/permissions";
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

async function getOverdueInvoices(societyId: string) {
  return prisma.invoice.findMany({
    where: {
      societyId,
      // RELANCEE inclus : une facture relancée reste impayée tant qu'elle n'a
      // pas basculé en PAYE / ANNULEE / IRRECOUVRABLE — sinon elle disparaîtrait
      // de la vue "en retard" dès le 1er envoi de relance.
      status: { in: ["EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE"] },
      invoiceType: { notIn: ["AVOIR", "QUITTANCE"] },
      dueDate: { lt: new Date() },
    },
    select: {
      id: true,
      invoiceNumber: true,
      totalTTC: true,
      dueDate: true,
      payments: { select: { amount: true } },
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
    take: 50,
  });
}

export default async function FacturationPage({ searchParams }: PageProps) {
  const headersList = await headers();
  const societyId = headersList.get("x-society-id");
  if (!societyId) redirect("/societes");

  const session = await getFullSession();
  if (!session?.user?.id) redirect("/login");

  await requireSocietyAccess(session.user.id, societyId);

  const resolvedSearchParams = (await searchParams) ?? {};
  const initialTab = parseFacturationTab(resolvedSearchParams.tab);
  const register: InvoiceRegister | null =
    initialTab === "factures" || initialTab === "quittances" ? initialTab : null;
  const listQuery = parseInvoiceListQuery(resolvedSearchParams);
  const current = flattenSearchParams(resolvedSearchParams);

  const [overview, overdueInvoices, failedDeliveries, registerList, registerUnfilteredCount, buildings] =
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
  // "Impayés" : aligné sur overdueInvoices (même source que l'onglet Relances).
  // Restant dû = totalTTC − paiements reçus (déduit les paiements partiels).
  const overdueTotal = overdueInvoices.reduce(
    (sum, invoice) =>
      sum +
      invoice.totalTTC -
      invoice.payments.reduce((paid, payment) => paid + payment.amount, 0),
    0
  );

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
        <div className="rounded-xl border border-border/60 bg-gradient-to-br from-blue-50/80 to-card dark:from-blue-950/20 dark:to-card p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-500/10 flex items-center justify-center shrink-0">
              <Euro className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{formatCurrencyAmountFr(totalTTC)}</p>
              <p className="text-xs text-muted-foreground">Total TTC facturé</p>
            </div>
          </div>
        </div>
        <Link
          href="/facturation?tab=relances"
          className="rounded-xl border border-border/60 bg-gradient-to-br from-[var(--color-status-negative-bg)]/80 to-card p-5 shadow-sm transition-colors hover:bg-accent/30"
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-[var(--color-status-negative-bg)] flex items-center justify-center shrink-0">
              <AlertTriangle className="h-5 w-5 text-[var(--color-status-negative)]" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums text-[var(--color-status-negative)]">
                {formatCurrencyAmountFr(overdueTotal)}
              </p>
              <p className="text-xs text-muted-foreground">
                Impayés ({overdueInvoices.length}) — restant dû
              </p>
            </div>
          </div>
        </Link>
        <Link
          href="/facturation#a-envoyer"
          className={`rounded-xl border border-border/60 bg-gradient-to-br from-amber-50/80 to-card p-5 shadow-sm transition-colors ${
            toSendKpiCount > 0 ? "hover:bg-accent/30" : "opacity-60"
          } dark:from-amber-950/20 dark:to-card`}
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
              <Mail className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{toSendKpiCount}</p>
              <p className="text-xs text-muted-foreground">À envoyer (validées)</p>
            </div>
          </div>
        </Link>
        <Link
          href="/facturation?tab=brouillons"
          className="rounded-xl border border-border/60 bg-gradient-to-br from-violet-50/80 to-card p-5 shadow-sm transition-colors hover:bg-accent/30 dark:from-violet-950/20 dark:to-card"
        >
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-violet-500/10 flex items-center justify-center shrink-0">
              <Clock className="h-5 w-5 text-violet-600 dark:text-violet-400" />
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
          className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            Files de travail volumineuses : seules les {INVOICE_QUEUE_LIMIT} premières factures de chaque file
            (brouillons, à envoyer) sont chargées ici. Traitez-les par lots ; les compteurs portent sur la totalité.
          </p>
        </div>
      )}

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
