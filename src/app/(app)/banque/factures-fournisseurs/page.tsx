import {parisDay} from "@/lib/supplier-workbench/purchases";
import { SupplierDesk } from "./supplier-desk";
import { visibleGroups, exercises } from "@/lib/supplier-workbench";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { InboundRetryButton } from "./_components/inbound-retry-button";
import {retryWindow,inboxHref} from "@/lib/supplier-workbench/inbound-review";
import { INBOUND_MAX_AUTO_ATTEMPTS, INBOUND_PROCESSING_STALE_MS, INBOUND_RECEIVED_GRACE_MS, inboundRetryDelayMs } from "@/lib/supplier-inbound-import";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { SupplierInvoiceStatusBadge } from "@/components/ui/status-badge";
import { SUPPLIER_PAYMENT_STATUS_LABELS } from "@/lib/labels/supplier-invoice-status";

import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { reviewInbound, revokeSender } from "@/actions/supplier-inbox";
export const metadata = { title: "Factures fournisseurs" };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function FacturesFournisseursPage({ searchParams }: PageProps) {
  const h = await headers();
  const societyId = await requirePageSocietyAccess(h.get("x-society-id"), "GESTIONNAIRE");
  if (!societyId) redirect("/societes");

  const admin = await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "read" });
  const inbox = admin ? await prisma.supplierInboxConfig.findUnique({ where: { societyId }, select: { trustedSenders: true, isActive: true } }) : null;
  const resolvedParams = await searchParams;
  const pagination = parsePaginationParams(resolvedParams);
  const statusFilter =
    typeof resolvedParams.status === "string" ? resolvedParams.status : undefined;
  const bankAccountIdsFilter =
    typeof resolvedParams.bankAccountIds === "string"
      ? resolvedParams.bankAccountIds.split(",").filter(Boolean)
      : [];

  const inboxPage = Math.max(1, Math.min(10000, Number.parseInt(String(resolvedParams.inboxPage), 10) || 1));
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

  const [invoices, total, kpis, paymentDashboard, pendingInbound] = await Promise.all([
    prisma.supplierInvoice.findMany({
      where,
      select: {
        id: true, societyId: true, currency: true, invoiceNumber: true, supplierName: true, createdAt: true, dueDate: true,
        amountTTC: true, status: true, paymentStatus: true, reference: true, invoiceDate: true,
        building: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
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
    // Pièces reçues par courriel pas (encore) importées : en erreur, en attente ou en cours (A225).
    prisma.supplierInboundAttachment.findMany({
      where: { societyId, status: { in: ["ERROR", "RECEIVED", "PROCESSING"] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (inboxPage - 1) * 50,
      take: 51,
      select: {
        id: true,
        emailReceivedAt: true, createdAt: true, lastAttemptAt: true,
        fileName: true,
        senderEmail: true, senderReviewRequired: true,
        emailSubject: true,
        status: true,
        attempts: true,
        lastError: true,
      },
    }),
  ]);

  const [totalCount, pendingCount, validatedThisMonth] = kpis;

  const isEmpty = total === 0 && !pagination.search && !statusFilter && !bankAccountIdsFilter.length;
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
            Les fiches de la société incluent les factures rejetées. Les pièces en attente d’import sont séparées.
          </p>
        </div>
        <Button asChild className="gap-1.5">
          <Link href="/facturation/facturier">Facturier achats et ventes</Link>
        </Button>
        <Button asChild className="gap-1.5">
          <Link href="/banque/factures-fournisseurs/nouveau">
            <Plus className="h-4 w-4" />
            Importer des factures
          </Link>
        </Button>
      </div>

      <SupplierDesk key={JSON.stringify([societyId,page,inboxPage,statusFilter,pagination.search,bankAccountIdsFilter])}
        today={parisDay(now)} purchasePage={page} purchaseTotal={total}
        groups={visibleGroups(societyId,invoices)} examples={exercises()}
        purchases={invoices.filter(i=>i.societyId===societyId).map(i=>({
          ref:i.invoiceNumber||"Référence à vérifier", issuer:i.supplierName||"Fournisseur inconnu",
          id:i.id, invoiceDay:i.invoiceDate ? parisDay(i.invoiceDate) : null,
          dueDay:i.dueDate ? parisDay(i.dueDate) : null, building:i.building?.name,
          order:i.paymentStatus, status:i.status, currency:i.currency, amount:i.amountTTC
        }))}
        inboxPage={inboxPage} inboxMore={pendingInbound.length>50}
        inbox={pendingInbound.slice(0,50).map((p,i)=>({
          name:p.fileName,state:p.status,attempts:p.attempts,review:p.senderReviewRequired,
          received:p.emailReceivedAt?formatDate(p.emailReceivedAt):undefined,anchor:"piece-recue-"+i,
          timing:retryWindow(p,now,{max:INBOUND_MAX_AUTO_ATTEMPTS,grace:INBOUND_RECEIVED_GRACE_MS,
            stale:INBOUND_PROCESSING_STALE_MS,delay:inboundRetryDelayMs})
        }))}
        shared={process.env.MG_SHARED_RECEIPTS==="1"}/>
      {resolvedParams.attribution==="verifier" && <p role="alert">Attribution non confirmée. Relisez la file avant toute nouvelle action.</p>}
      {process.env.MG_SHARED_RECEIPTS==="1" && await (await import("./reception-commune")).receptionCommune(societyId)}
      <section aria-label="Réception par courriel" className="space-y-1 rounded-lg border p-4 text-sm">
        <h2 className="font-medium">
          {pendingInbound.length || inboxPage > 1
            ? <a href="#pieces-non-importees" className="underline">Voir les pièces non importées · page {inboxPage}</a>
            : "Boîte de collecte · aucune pièce en attente d’import dans cette société"}
        </h2>
        {admin && (
          <p>
            {!inbox ? "Collecte non configurée pour cette société."
              : inbox.isActive ? "Collecte activée pour cette société. La remise de chaque courriel reste à vérifier."
              : "Collecte désactivée pour cette société."}
          </p>
        )}
        <p>Un courriel reçu sur une adresse générale ne suffit pas. Retrouvez la boîte dédiée dans Paramètres → Facturation. Vérifiez la remise du courriel et la société indiquée sur chaque pièce.</p>
        <p>Avant validation, recherchez les doublons, les charges existantes et les règlements en banque. Pour un appel de fonds, vérifiez aussi Charges → Syndics.</p>
      </section>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <p className="text-xs text-muted-foreground">Factures enregistrées</p>
            </div>
            <p className="text-xl font-bold text-[var(--color-brand-deep)]">{totalCount}</p>
            <p className="text-xs text-muted-foreground">toutes périodes</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="h-4 w-4 text-warning" />
              <p className="text-xs text-muted-foreground">En attente de validation</p>
            </div>
            <p className="text-xl font-bold text-warning">{pendingCount}</p>
            <p className="text-xs text-muted-foreground">à traiter</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="h-4 w-4 text-success" />
              <p className="text-xs text-muted-foreground">Validées à payer</p>
            </div>
            <p className="text-xl font-bold text-success">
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
              <Euro className="h-4 w-4 text-danger" />
              <p className="text-xs text-muted-foreground">Échéances en retard</p>
            </div>
            <p className="text-xl font-bold text-danger">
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
          <Button asChild variant="outline" size="sm">
            <Link href={buildPrepareSupplierPaymentsHref(bankAccountIdsFilter)}>Préparer les paiements</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link href="/banque/controle-comptable">Contrôle comptable</Link>
          </Button>
        </div>
      </div>

      {inbox?.trustedSenders?.map(sender => <form key={sender} action={revokeSender.bind(null, societyId, sender)}>
        {sender} <button className="underline">Retirer de l’ancienne liste</button>
      </form>)}
      {(pendingInbound.length > 0 || inboxPage > 1) && (
        <Card className="border-warning-border">
          <CardContent className="p-0">
            <div className="flex items-start gap-2 border-b border-border/60 px-4 py-3">
              <AlertCircle className="mt-0.5 h-4 w-4 text-warning" />
              <div>
                <p id="pieces-non-importees" className="text-sm font-medium text-[var(--color-brand-deep)]">
                  Pièces reçues par courriel non importées · page {inboxPage}
                  {inboxPage > 1 && <a className="ml-3 underline" href={inboxHref(buildPageHref(page),inboxPage-1)}>Précédente</a>}
                  {pendingInbound.length > 50 && inboxPage < 10000 && <a className="ml-3 underline" href={inboxHref(buildPageHref(page),inboxPage+1)}>Suivante</a>}
                </p>
                <p className="text-xs text-muted-foreground">
                  Un administrateur doit examiner chaque pièce. Ne regroupez pas les documents de plusieurs sociétés dans un même transfert. Après une erreur, le délai minimal entre les essais augmente à partir de 15 minutes ({INBOUND_MAX_AUTO_ATTEMPTS} essais au plus pour la reprise automatique). Vous pouvez aussi relancer l&apos;import d&apos;une pièce en erreur.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/60 bg-muted/40">
                    <th className="text-left font-medium text-muted-foreground px-4 py-2">Réception du courriel</th>
                    <th className="text-left font-medium text-muted-foreground px-4 py-2">Expéditeur</th>
                    <th className="text-left font-medium text-muted-foreground px-4 py-2">Fichier</th>
                    <th className="text-left font-medium text-muted-foreground px-4 py-2">État</th>
                    <th className="text-left font-medium text-muted-foreground px-4 py-2">Motif</th>
                    <th className="text-right font-medium text-muted-foreground px-4 py-2">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {pendingInbound.slice(0, 50).map((piece,i) => (
                    <tr key={piece.id} id={"piece-recue-"+i} tabIndex={-1} className="scroll-mt-24 target:bg-warning-soft target:text-warning">
                      <td className="px-4 py-2 text-muted-foreground">{piece.emailReceivedAt ? formatDate(piece.emailReceivedAt) : "Date inconnue"}</td>
                      <td className="px-4 py-2">
                        <span className="block">{piece.senderEmail ?? "—"}</span>
                        {piece.emailSubject && <span className="block text-xs text-muted-foreground">{piece.emailSubject}</span>}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs">{piece.fileName}</td>
                      <td className="px-4 py-2">
                        {piece.senderReviewRequired ? "Validation administrateur requise" : piece.status === "ERROR"
                          ? `En erreur (${piece.attempts} essai${piece.attempts > 1 ? "s" : ""})`
                          : piece.status === "PROCESSING"
                            ? "Import en cours"
                            : "En attente d'import"}
                      </td>
                      <td className="px-4 py-2 text-xs text-muted-foreground">{piece.lastError ?? "—"}</td>
                      <td className="px-4 py-2 text-right">
                        {admin && piece.senderReviewRequired && <div className="flex flex-wrap gap-2">
                          <form action={reviewInbound.bind(null, societyId, piece.id, "once")}><button className="underline">Importer une fois</button></form>
                          <form action={reviewInbound.bind(null, societyId, piece.id, "reject")}><button className="underline">Refuser</button></form>
                        </div>}
                        {piece.status === "ERROR" && <InboundRetryButton societyId={societyId} attachmentId={piece.id} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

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
                          Création de la fiche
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
                            <SupplierInvoiceStatusBadge status={invoice.status} />
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {invoice.paymentStatus
                              ? SUPPLIER_PAYMENT_STATUS_LABELS[invoice.paymentStatus] ?? invoice.paymentStatus
                              : invoice.status === "PAID" ? "Réglée" : "Aucun ordre indiqué"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Button asChild variant="ghost" size="sm" className="gap-1.5 h-7 text-xs">
                              <Link href={`/banque/factures-fournisseurs/${invoice.id}`}>
                                <Eye className="h-3.5 w-3.5" />
                                Voir
                              </Link>
                            </Button>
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
                  <Button asChild variant="outline" size="sm">
                    <Link href={buildPageHref(page - 1)}>
                      Précédent
                    </Link>
                  </Button>
                )}
                {skip + pageSize < total && (
                  <Button asChild variant="outline" size="sm">
                    <Link href={buildPageHref(page + 1)}>
                      Suivant
                    </Link>
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
