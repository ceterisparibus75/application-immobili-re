import type { WorkItem } from "@/lib/work-queue";
import { prisma } from "@/lib/prisma";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { isInvoiceOverdue, invoiceRemainingDue, INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";
import { toCents } from "@/lib/money-cents";
import { billingAddress, lastRefacturationReminder } from "@/lib/refacturation-reminder";
import { latestSentReminder } from "@/lib/work-reminder";
import { formatCurrency } from "@/lib/utils";
import { formatDateFr, toParisDayKey } from "@/lib/paris-date";
import { ReminderForm } from "./reminder-form";
import PaymentForm from "../../facturation/[id]/_components/payment-form";

type Props = {
  societyId: string; item: WorkItem; back: string;
  canPay: boolean; canRemind: boolean; canSeeBalance: boolean;
};

async function Overdue({ societyId, item, canPay, canRemind, canSeeBalance }: Props) {
  const invoice = await prisma.invoice.findFirst({
    where: { societyId, id: item.entityId },
    select: {
      ...INVOICE_REMAINING_DUE_SELECT, tenantId: true, leaseId: true, sentAt: true, invoiceNumber: true,
      invoiceType: true, status: true, dueDate: true,
      tenant: { select: { societyId: true, deletedAt: true, email: true, billingEmail: true } },
      lease: { select: { societyId: true, tenant: { select: { id: true, email: true, billingEmail: true } } } },
    },
  });
  if (!invoice || invoice.status === "LITIGIEUX" || !isInvoiceOverdue(invoice, new Date())) return <p>Facture indisponible.</p>;
  const standalone = invoice.leaseId === null && invoice.invoiceType === "REFACTURATION";
  const [balances, last, proof] = await Promise.all([
    canSeeBalance ? computeTenantBalances(societyId, [invoice.tenantId]) : null,
    canRemind && !standalone ? latestSentReminder(societyId, item.entityId) : null,
    canRemind && standalone ? lastRefacturationReminder(societyId, item.entityId) : null,
  ]);
  const balance = balances?.get(invoice.tenantId);
  const remaining = invoiceRemainingDue(invoice, { basis: "locataire" });
  const net = invoiceRemainingDue(invoice);
  const tenant = invoice.lease?.societyId === societyId ? invoice.lease.tenant : null;
  const email = standalone ? billingAddress(invoice.tenant, societyId) : tenant && tenant.id === invoice.tenantId ? tenant.billingEmail || tenant.email : null;
  const blocked = balance !== undefined && toCents(balance) < toCents(remaining);
  const labels = { RELANCE_1: "Rappel amiable", RELANCE_2: "Relance formelle", MISE_EN_DEMEURE: "Mise en demeure", CONTENTIEUX: "Contentieux" };
  return <div className="space-y-5">
    <div className="rounded-xl bg-muted/50 p-4 text-sm">
      <p>Échéance du {formatDateFr(invoice.dueDate)}</p>
      <p className="flex justify-between gap-3 pt-2">Reste sur la facture TTC <strong>{formatCurrency(remaining)}</strong></p>
      {balance !== undefined && <p className="flex justify-between gap-3 pt-2">Solde du locataire <strong>{formatCurrency(balance)}</strong></p>}
    </div>
    {canRemind && (standalone && (!invoice.sentAt || !invoice.invoiceNumber)
      ? <p>Envoyez la facture avant de la relancer.</p>
      : !standalone && (!tenant || tenant.id !== invoice.tenantId)
      ? <p>Le bail ne permet pas de confirmer le locataire de cette facture.</p>
      : !email ? <p>Adresse du locataire absente ou invalide. Vérifiez la fiche locataire.</p>
      : proof?.status === "SENDING" ? <p>Rappel en cours ou non confirmé. Vérifiez le suivi des envois.</p>
      : proof?.status === "COMPLAINED" ? <p>Le destinataire a signalé ce message. Aucun nouvel envoi possible.</p>
      : blocked ? <p className="rounded-lg bg-warning-soft p-3 text-sm">Le solde du locataire est inférieur au montant de la relance. Vérifiez les crédits à affecter avant de relancer.</p>
      : <ReminderForm societyId={societyId} invoiceId={item.entityId} email={email} cents={toCents(remaining)}
          refacturationTenantId={standalone ? invoice.tenantId : undefined}
          lastId={proof?.id ?? last?.id ?? null} lastLabel={proof
            ? proof.status === "FAILED" || proof.status === "BOUNCED"
              ? "Le dernier rappel a échoué. Vérifiez l’adresse avant de réessayer."
              : `Dernier rappel de facture envoyé le ${formatDateFr(proof.sentAt)}`
            : last ? `${labels[last.level]} envoyé${last.sentAt ? " le " + formatDateFr(last.sentAt) : ""}` : null} />)}
    {canPay && <div className="space-y-2">
      {net !== remaining && <p className="text-sm">Montant net attendu du mandataire · {formatCurrency(net)}</p>}
      <PaymentForm key={net} invoiceId={item.entityId} societyId={societyId} remaining={net} fromQueue />
    </div>}
    {!canRemind && !canPay && <p>Vous pouvez affecter cette facture à un membre habilité.</p>}
  </div>;
}

async function Bank({ societyId, item, account }: { societyId: string; item: WorkItem; account: string }) {
  const { default: ReconciliationClient } = await import("../../banque/[id]/rapprochement/_components/reconciliation-client");
  const queries = await import("@/actions/bank-reconciliation");
  const [transactions, payments, pendingInvoices, loanLines, supplierInvoices, suggestions, balanceAdjustments] = await Promise.all([
    queries.getUnreconciledTransactions(societyId, account, item.entityId),
    queries.getUnreconciledPayments(societyId),
    queries.getPendingInvoices(societyId),
    queries.getUpcomingLoanLines(societyId),
    queries.getSupplierInvoicesToReconcile(societyId),
    queries.getBankReconciliationSuggestions(societyId, account, item.entityId),
    queries.getUnreconciledBalanceAdjustments(societyId),
  ]);
  if (!transactions.length) return <p>Cette opération n’est plus disponible.</p>;
  return <ReconciliationClient initialId={item.entityId} focused societyId={societyId} bankAccountId={account}
    transactions={transactions} payments={payments} pendingInvoices={pendingInvoices} loanLines={loanLines}
    supplierInvoices={supplierInvoices} suggestions={suggestions} balanceAdjustments={balanceAdjustments} />;
}

// Seule une tâche ouverte relue côté serveur fournit les identifiants de destination.
export async function WorkExecution(props: Props) {
  const { item, societyId, back } = props;
  const source = new URL(item.href, "https://local.invalid");
  const parts = source.pathname.split("/");
  const params = Promise.resolve({ id: parts.at(-1)! });
  switch (item.type) {
    case "invoice_overdue": return <Overdue {...props} />;
    case "bank_reconcile": return <Bank societyId={societyId} item={item} account={parts[2]} />;
    case "invoice_draft":
    case "invoice_send":
    case "invoice_delivery": {
      const { default: Invoice } = await import("../../facturation/[id]/page");
      return <Invoice params={params} />;
    }
    case "rent_revision": {
      const { getSocietyRevisions } = await import("@/actions/rent-revision-list");
      const { RevisionCard } = await import("@/components/revisions/revision-card");
      const result = await getSocietyRevisions(societyId, {
        ids: [item.entityId], leaseId: parts.at(-1), statuses: ["PROPOSEE"], limit: 1,
      });
      if (!result.success) return <p role="alert">{result.error || "Révision indisponible."}</p>;
      const revision = result.data?.[0];
      if (!revision || revision.id !== item.entityId || revision.lease.id !== parts.at(-1) ||
          revision.status !== "PROPOSEE" || revision.lease.status !== "EN_COURS") {
        return <p role="status">Cette révision n’est plus en attente. Actualisez la file.</p>;
      }
      return <RevisionCard revision={revision} societyId={societyId} canEdit confirmValidation />;
    }
    case "lease_expiring": {
      const { getLeaseExitSummary } = await import("@/actions/lease-exit");
      const { LeaseExitPanel } = await import("../../baux/[id]/_components/lease-exit-panel");
      const { LeaseRenewal } = await import("./lease-renewal");
      if (!item.dueDate) return <p role="alert">Échéance indisponible.</p>;
      const lease = await prisma.lease.findFirst({
        where: { id: item.entityId, societyId, deletedAt: null, status: "EN_COURS", exitDate: null, endDate: item.dueDate },
        select: { id: true, tenantId: true, startDate: true, endDate: true, leaseType: true, isFurnished: true,
          legalEvents: { where: { type: "CONGE", status: "EN_COURS" }, select: { id: true }, take: 1 } },
      });
      if (!lease) return <p role="status">Le bail ou son échéance a changé. Actualisez la file.</p>;
      const summary = await getLeaseExitSummary(societyId, lease.id);
      if (!summary) return <p role="alert">Situation du bail indisponible. Rechargez la page.</p>;
      return <div className="space-y-4">
        <p>Fin du bail le <strong>{formatDateFr(lease.endDate)}</strong></p>
        {lease.legalEvents.length ? <p>Un congé est en cours. Vérifiez la sortie avant tout renouvellement.</p> :
          <LeaseRenewal societyId={societyId} leaseId={lease.id} tenantId={lease.tenantId}
            endDate={toParisDayKey(lease.endDate)} back={back} />}
        <LeaseExitPanel societyId={societyId} leaseId={lease.id} leaseType={lease.leaseType}
          isFurnished={lease.isFurnished} leaseStartDate={lease.startDate.toISOString()}
          currentTermEnd={lease.endDate.toISOString()} summary={summary} />
      </div>;
    }
    case "candidate_active": {
      const { default: Candidate } = await import("../../candidatures/[id]/page");
      return <Candidate params={params} />;
    }
    case "ticket_open": {
      const { default: Ticket } = await import("../../tickets/[id]/page");
      return <Ticket params={params} />;
    }
    case "diagnostic_expiring": {
      const { DiagnosticForm } = await import("../../patrimoine/immeubles/[id]/diagnostics/nouveau/diagnostic-form");
      const diagnostic = await prisma.diagnostic.findFirst({
        where: { id: item.entityId, building: { societyId } }, select: { type: true, buildingId: true },
      });
      return diagnostic && <DiagnosticForm buildingId={diagnostic.buildingId} back={back}
        renewal={{ type: diagnostic.type, itemKey: item.itemKey, societyId }} />;
    }
    case "charge_review": {
      const { default: Reports } = await import("../../charges/comptes-rendus/page");
      return <Reports searchParams={Promise.resolve({ ...Object.fromEntries(source.searchParams), report: item.entityId })} />;
    }
    case "gdpr_request": {
      const { default: Privacy } = await import("../../rgpd/page");
      return <Privacy searchParams={Promise.resolve({ demande: item.entityId, unique: "1" })} />;
    }
    case "import_journal": {
      const { default: Journal } = await import("../../comptabilite/grand-livre/importer/page");
      return <Journal />;
    }
    case "import_contact":
    case "import_property":
    case "import_tenant": {
      const { default: Import } = await import("../../administration/import/page");
      return <Import searchParams={Promise.resolve({ type: source.searchParams.get("type") ?? undefined })} />;
    }
  }
}
