import {
  getUnreconciledTransactions,
  getUnreconciledPayments,
  getReconciledItems,
  getPendingInvoices,
  getUpcomingLoanLines,
  getSupplierInvoicesToReconcile,
  getBankReconciliationSuggestions,
  getUnreconciledBalanceAdjustments,
} from "@/actions/bank-reconciliation";
import { getBankAccountSummaryById } from "@/actions/bank";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, FileText } from "lucide-react";
import Link from "next/link";
import { formatDate, formatCurrency } from "@/lib/utils";
import ReconciliationClient from "./_components/reconciliation-client";
import { ReconciledItemActions } from "./_components/reconciled-item-actions";
import { Suspense } from "react";
import { requirePageSocietyAccess } from "@/lib/active-society";

export default async function RapprochementPage({
  params, searchParams,
}: {
  searchParams: Promise<{transaction?:string}>;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const focus = (await searchParams)?.transaction;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const accountPromise = getBankAccountSummaryById(societyId, id);
  const reconciledPromise = getReconciledItems(societyId, id);
  const reconciliationDataPromise = Promise.all([
    getUnreconciledTransactions(societyId, id),
    getUnreconciledPayments(societyId),
    getPendingInvoices(societyId),
    getUpcomingLoanLines(societyId),
    getSupplierInvoicesToReconcile(societyId),
    getBankReconciliationSuggestions(societyId, id),
    getUnreconciledBalanceAdjustments(societyId),
  ]);

  const account = await accountPromise;
  if (!account) notFound();

  const [transactions, payments, pendingInvoices, loanLines, supplierInvoices, suggestions, balanceAdjustments] = await reconciliationDataPromise;

  const totalRight = payments.length + pendingInvoices.length + loanLines.length + supplierInvoices.length + balanceAdjustments.length;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <Button asChild aria-label="Retour" variant="ghost" size="icon">
            <Link href={`/banque/${id}`}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Rapprochement bancaire</h1>
            <p className="text-muted-foreground">{account.accountName} — {account.bankName}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" asChild><Link href="/charges/controle">Contrôle des charges</Link></Button>
          <Badge variant="secondary">{transactions.length} transaction{transactions.length !== 1 ? "s" : ""} à rapprocher</Badge>
          <Badge variant="secondary">{totalRight} élément{totalRight !== 1 ? "s" : ""} attendu{totalRight !== 1 ? "s" : ""}</Badge>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ["Débits à traiter", formatCurrency(transactions.reduce((sum,t) => sum + Math.max(0,-toCents(t.amount)),0)/100)],
          ["Crédits à affecter", formatCurrency(transactions.reduce((sum,t) => sum + (t.amount > 0 ? toCents(t.remainingAmount ?? t.amount) : 0),0)/100)],
          ["Opérations sans suggestion", transactions.length - suggestions.filter(s => s.bestCandidate).length],
        ].map(([label, value]) => <Card key={label}><CardContent className="pt-4 pb-4">
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="text-xl font-semibold tabular-nums">{value}</p>
        </CardContent></Card>)}
      </div>

      <ReconciliationClient initialId={transactions.find(t=>t.id===focus)?.id}
        societyId={societyId}
        bankAccountId={id}
        transactions={transactions}
        payments={payments}
        pendingInvoices={pendingInvoices}
        loanLines={loanLines}
        supplierInvoices={supplierInvoices}
        suggestions={suggestions}
        balanceAdjustments={balanceAdjustments}
      />

      <Suspense fallback={<ReconciledItemsSkeleton />}>
        <SupplierHistory societyId={societyId} bankAccountId={id} />
      </Suspense>
      <Suspense fallback={<ReconciledItemsSkeleton />}>
        <ReconciledItemsSection
          promise={reconciledPromise}
          societyId={societyId}
          remaining={new Map(transactions.map(t => [t.id, t.remainingAmount]))}
        />
      </Suspense>
    </div>
  );
}

type ReconciledItems = Awaited<ReturnType<typeof getReconciledItems>>;

async function ReconciledItemsSection({
  promise,
  remaining,
  societyId,
}: {
  promise: Promise<ReconciledItems>;
  remaining: Map<string, number>;
  societyId: string;
}) {
  const reconciled = await promise;

  if (reconciled.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Règlements affectés ({reconciled.length})</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="divide-y">
          {reconciled.map((r) => (
            <div key={r.id} className="flex items-center justify-between py-3 flex-wrap gap-2">
              <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <p className="text-sm font-medium">{r.transaction.label}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(r.transaction.transactionDate)} ·{" "}
                  {r.payment.invoice.tenant?.companyName ??
                    `${r.payment.invoice.tenant?.firstName ?? ""} ${r.payment.invoice.tenant?.lastName ?? ""}`.trim()}
                </p>
                <p className="text-sm tabular-nums">
                  Affecté : {formatCurrency(r.amount)} sur {formatCurrency(r.transaction.amount)}
                </p>
                {!r.transaction.isReconciled && remaining.has(r.transaction.id) && (
                  <p className="text-sm font-medium tabular-nums">
                    Reste à affecter : {formatCurrency(remaining.get(r.transaction.id)!)}
                  </p>
                )}
              </div>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <Badge variant={r.transaction.isReconciled ? "success" : "warning"} className="text-xs">
                  {r.transaction.isReconciled ? "Virement rapproché" : "Virement partiel"}
                </Badge>
                {r.transaction.journalEntryId && (
                  <Badge role="status" variant="outline" className="gap-1 text-xs">
                    <FileText className="h-3 w-3" />
                    Écriture de banque générée
                  </Badge>
                )}
                <ReconciledItemActions
                  societyId={societyId}
                  residual={r.residual}
                  reconciliationId={r.id}
                  transactionId={r.transaction.id}
                  hasJournalEntry={Boolean(r.transaction.journalEntryId)}
                />
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function ReconciledItemsSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-5 w-56" />
      </CardHeader>
      <CardContent className="space-y-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </CardContent>
    </Card>
  );
}


async function SupplierHistory({ societyId, bankAccountId }: { societyId: string; bankAccountId: string }) {
  const rows = await prisma.$queryRaw<Array<{id:string; label:string; amount:number; transactionDate:Date; journalEntryId:string}>>`
    SELECT t.id, t.label, t.amount, t."transactionDate", t."journalEntryId"
    FROM "BankTransaction" t JOIN "BankAccount" a ON a.id=t."bankAccountId"
    WHERE a."societyId"=${societyId} AND a.id=${bankAccountId} AND t."isReconciled" AND t.amount<0
      AND (EXISTS (SELECT 1 FROM "SupplierInvoice" i WHERE i."societyId"=a."societyId"
        AND i."bankJournalEntryId"=t."journalEntryId" AND i.status='PAID')
        OR EXISTS (SELECT 1 FROM "Charge" c WHERE c."bankTransactionId"=t.id AND c."societyId"=a."societyId"))
    ORDER BY t."transactionDate" DESC, t.id LIMIT 50`;
  if (!rows.length) return null;
  const invoices = await prisma.supplierInvoice.findMany({
    where: { societyId, bankJournalEntryId: { in: rows.map(r => r.journalEntryId).filter(Boolean) }, status: "PAID" },
    select: { id: true, invoiceNumber: true, supplierName: true, paymentReference: true, amountTTC: true,
      chargeId: true, bankJournalEntryId: true },
  });
  const charges = await prisma.charge.findMany({
    where:{societyId,bankTransactionId:{in:rows.map(r=>r.id)}},
    select:{id:true,bankTransactionId:true,supplierName:true,description:true,amount:true},
  });
  const groups = new Map<string, typeof invoices>();
  for (const invoice of invoices) {
    const key = invoice.bankJournalEntryId!;
    groups.set(key, [...(groups.get(key) ?? []), invoice]);
  }
  return <Card><CardHeader><CardTitle>Derniers débits fournisseurs rapprochés</CardTitle></CardHeader>
    <CardContent className="divide-y text-sm">{rows.map(t => {
      const bills = groups.get(t.journalEntryId) ?? [];
      const direct = charges.filter(c=>c.bankTransactionId===t.id&&!bills.some(b=>b.chargeId===c.id));
      if (!bills.length && !direct.length) return null;
      const remainder = -toCents(t.amount) - direct.reduce((n,c)=>n+toCents(c.amount),0) - bills.reduce((n, b) => n + toCents(b.amountTTC ?? 0), 0);
      return <details key={t.id} className="py-3">
        <summary className="cursor-pointer"><strong>{formatCurrency(t.amount)}</strong> · {formatDate(t.transactionDate)} · {bills[0]?.supplierName ?? direct[0]?.supplierName}
          {remainder !== 0 && <span className="ml-2 text-muted-foreground">Écart avec les factures · {formatCurrency(remainder / 100)}</span>}
        </summary>
        <p className="my-2 text-muted-foreground">{t.label}</p>
        {direct.map(c=><Link className="block underline py-1" key={c.id} href={"/charges/"+c.id}>{c.description} · {formatCurrency(c.amount)}</Link>)}
        {bills.map(b => <div key={b.id} className="py-1">
          <Link className="underline" href={"/banque/factures-fournisseurs/" + b.id}>{b.invoiceNumber || "Facture"} · {formatCurrency(b.amountTTC ?? 0)}</Link>
          {b.chargeId && <Link className="ml-3 underline" href={"/charges/" + b.chargeId}>Voir la charge</Link>}
          <p className="break-words text-muted-foreground">{b.paymentReference}</p>
        </div>)}
      </details>;
    })}</CardContent></Card>;
}
