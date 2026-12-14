import { getBankAccountById } from "@/actions/bank";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/utils";
import { isNeutralCategory } from "@/lib/cashflow-categories";
import { buildMonthlyTransactionGroups } from "@/lib/bank-transactions";
import {
  ArrowLeft,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  GitMerge,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Info,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { TransactionFilters } from "./_components/transaction-filters";
import ImportStatement from "./_components/import-statement";
import SyncButton from "./_components/sync-button";
import RecalculateButton from "./_components/recalculate-button";
import { ExportTransactions } from "@/components/exports/export-transactions";
import { RenewConsentButton } from "../_components/renew-consent-button";
import { PowensDiagnosticButton } from "../_components/powens-diagnostic-button";
import { BankAccountActionsMenu } from "../_components/bank-account-actions-menu";
import { requirePageSocietyAccess } from "@/lib/active-society";

const CONSENT_WARNING_MS = 15 * 24 * 60 * 60 * 1000;

function consentExpiryClass(expiresAt: Date): string {
  const now = Date.now();
  if (expiresAt.getTime() <= now) return "text-destructive";
  if (expiresAt.getTime() <= now + CONSENT_WARNING_MS) return "text-[var(--color-status-caution)]";
  return "text-muted-foreground";
}

export default async function BankAccountDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ dateFrom?: string; dateTo?: string; category?: string; direction?: string; period?: string; month?: string }>;
}) {
  const { id } = await params;
  const filters = await searchParams;
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const account = await getBankAccountById(societyId, id, filters);
  if (!account) notFound();

  const credits = account.transactions
    .filter((t) => t.amount > 0 && !isNeutralCategory(t.category ?? ""))
    .reduce((s, t) => s + t.amount, 0);
  const debits = account.transactions
    .filter((t) => t.amount < 0 && !isNeutralCategory(t.category ?? ""))
    .reduce((s, t) => s + t.amount, 0);
  const monthlyGroups = buildMonthlyTransactionGroups(account.transactions);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div className="flex items-center gap-4">
          <Link href="/banque">
            <Button aria-label="Retour" variant="ghost" size="icon" className="text-foreground">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {account.accountName}
              </h1>
              <span className={`inline-flex text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                account.isActive ? "bg-[var(--color-status-positive-bg)] text-[var(--color-status-positive)]" : "bg-gray-100 text-gray-500"
              }`}>
                {account.isActive ? "Actif" : "Inactif"}
              </span>
              {account.connection && (
                <span className="inline-flex text-[10px] font-medium px-2 py-0.5 rounded-full bg-[var(--color-brand-light)] text-[var(--color-brand-blue)]">
                  {account.qontoAccountId ? "Qonto" : "Open Banking"} · {account.connection.institutionName}
                </span>
              )}
            </div>
            <p className="text-muted-foreground">
              {account.bankName} — {account.ibanMasked}
            </p>
            <div className="mt-0.5 space-y-0.5 text-xs">
              {account.lastSyncAt && (
                <p className="text-muted-foreground">
                  Dernier import : {formatDate(account.lastSyncAt)}
                  {account.lastSyncAttemptAt &&
                    account.lastSyncAttemptAt.getTime() !== account.lastSyncAt.getTime() && (
                      <> · Dernière tentative : {formatDate(account.lastSyncAttemptAt)}</>
                    )}
                </p>
              )}
              {account.lastSyncError && (
                <p className="text-destructive font-medium">
                  Sync en erreur : {account.lastSyncError}
                </p>
              )}
              {account.connection?.expiresAt && (
                <p
                  className={consentExpiryClass(account.connection.expiresAt)}
                >
                  Consentement PSD2 valide jusqu&apos;au{" "}
                  {formatDate(account.connection.expiresAt)}
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <ExportTransactions data={account.transactions.map((t) => ({
            transactionDate: new Date(t.transactionDate).toLocaleDateString("fr-FR"),
            label: t.label,
            amount: t.amount,
            reference: t.reference ?? "",
            category: t.category ?? "",
            isReconciled: t.isReconciled,
          }))} />
          <RecalculateButton bankAccountId={account.id} societyId={societyId} />
          {(account.powensAccountId || account.qontoAccountId) && (
            <SyncButton bankAccountId={account.id} societyId={societyId} />
          )}
          {account.connection?.provider === "POWENS" && account.connection.id && (
            <>
              <RenewConsentButton
                connectionId={account.connection.id}
                label="Renouveler consentement"
                variant="outline"
              />
              <PowensDiagnosticButton connectionId={account.connection.id} />
            </>
          )}
          <Link href={`/banque/${id}/rapprochement`}>
            <Button variant="outline" className="rounded-lg border-border/60">
              <GitMerge className="h-4 w-4" />
              Rapprochement
              {account.unreconciledCount > 0 && (
                <span className="ml-1 inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--color-status-caution-bg)] text-[var(--color-status-caution)]">
                  {account.unreconciledCount}
                </span>
              )}
            </Button>
          </Link>
          <BankAccountActionsMenu
            bankAccountId={account.id}
            accountName={account.accountName}
            isActive={account.isActive}
          />
        </div>
      </div>

      {/* KPIs */}
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="bg-card rounded-xl p-5 shadow-brand">
          <p className="text-xs text-muted-foreground mb-1">Solde actuel</p>
          <p className={`text-2xl font-bold tabular-nums ${
            account.currentBalance >= 0 ? "text-foreground" : "text-[var(--color-status-negative)]"
          }`}>
            {account.currentBalance.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
          </p>
        </div>
        <div className="bg-card rounded-xl p-5 shadow-brand">
          <div className="flex items-center gap-2 mb-1">
            <div className="flex h-5 w-5 items-center justify-center rounded bg-[var(--color-status-positive-bg)]">
              <TrendingUp className="h-3 w-3 text-[var(--color-status-positive)]" />
            </div>
            <p className="text-xs text-muted-foreground">Entrées</p>
          </div>
          <p className="text-xl font-bold tabular-nums text-[var(--color-status-positive)]">
            +{credits.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
          </p>
        </div>
        <div className="bg-card rounded-xl p-5 shadow-brand">
          <div className="flex items-center gap-2 mb-1">
            <div className="flex h-5 w-5 items-center justify-center rounded bg-[var(--color-status-negative-bg)]">
              <TrendingDown className="h-3 w-3 text-[var(--color-status-negative)]" />
            </div>
            <p className="text-xs text-muted-foreground">Sorties</p>
          </div>
          <p className="text-xl font-bold tabular-nums text-[var(--color-status-negative)]">
            {debits.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
          </p>
        </div>
        <div className="bg-card rounded-xl p-5 shadow-brand">
          <div className="flex items-center gap-2 mb-1">
            <div className="flex h-5 w-5 items-center justify-center rounded bg-[var(--color-status-caution-bg)]">
              <Clock className="h-3 w-3 text-[var(--color-status-caution)]" />
            </div>
            <p className="text-xs text-muted-foreground">Non rapprochées</p>
          </div>
          <p className={`text-xl font-bold tabular-nums ${account.unreconciledCount > 0 ? "text-[var(--color-status-caution)]" : "text-muted-foreground"}`}>
            {account.unreconciledCount}
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {/* Transactions */}
        <div>
          <Card className="border-0 shadow-brand bg-card rounded-xl overflow-hidden">
            <CardHeader>
              <CardTitle className="text-base font-semibold text-foreground">
                Transactions ({account.transactions.length}{account._count.transactions !== account.transactions.length ? ` sur ${account._count.transactions}` : ""})
              </CardTitle>
            </CardHeader>
            <Suspense>
              <TransactionFilters />
            </Suspense>
            <CardContent className="p-0">
              {account.transactions.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  Aucune transaction enregistrée
                </p>
              ) : (
                <div className="divide-y divide-border/50">
                  {monthlyGroups.map((group) => (
                    <section key={group.monthKey} className="divide-y divide-border/50">
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-4 py-2">
                        <div>
                          <p className="text-sm font-semibold capitalize">{group.label}</p>
                          <p className="text-xs text-muted-foreground">{group.count} opération{group.count !== 1 ? "s" : ""}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <span className="text-[var(--color-status-positive)]">Entrées {formatCurrency(group.totalCredit)}</span>
                          <span className="text-[var(--color-status-negative)]">Sorties {formatCurrency(group.totalDebit)}</span>
                          <span className={group.net >= 0 ? "font-semibold text-foreground" : "font-semibold text-[var(--color-status-negative)]"}>
                            Net {formatCurrency(group.net)}
                          </span>
                        </div>
                      </div>
                      {group.transactions.map((transaction) => {
                        const isCredit = transaction.amount >= 0;
                        return (
                          <div
                            key={transaction.id}
                            className="flex items-center gap-3 px-4 py-3 hover:bg-accent/30 transition-colors"
                          >
                            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              isCredit
                                ? "bg-[var(--color-status-positive-bg)]"
                                : "bg-[var(--color-status-negative-bg)]"
                            }`}>
                              {isCredit
                                ? <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--color-status-positive)]" />
                                : <ArrowUpRight className="h-3.5 w-3.5 text-[var(--color-status-negative)]" />
                              }
                            </div>

                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium truncate" title={transaction.label}>
                                {transaction.label}
                              </p>
                              <div className="flex items-center gap-2 mt-0.5">
                                <span className="text-xs text-muted-foreground">
                                  {new Date(transaction.transactionDate).toLocaleDateString("fr-FR")}
                                </span>
                                {transaction.reference && (
                                  <span className="text-xs text-muted-foreground truncate max-w-32" title={transaction.reference}>
                                    · {transaction.reference}
                                  </span>
                                )}
                                {transaction.category && (
                                  <span className="inline-flex text-[10px] font-medium px-1.5 py-0.5 rounded bg-accent text-accent-foreground">
                                    {transaction.category}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="text-right shrink-0">
                              <p className={`text-sm font-semibold tabular-nums ${
                                isCredit
                                  ? "text-[var(--color-status-positive)]"
                                  : "text-[var(--color-status-negative)]"
                              }`}>
                                {isCredit ? "+" : ""}{transaction.amount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                              </p>
                            </div>

                            <div className="shrink-0 w-6 flex justify-center" title={transaction.isReconciled ? "Rapproché" : "En attente"}>
                              {transaction.isReconciled
                                ? <CheckCircle2 className="h-4 w-4 text-[var(--color-status-positive)]" />
                                : <Clock className="h-4 w-4 text-muted-foreground/40" />
                              }
                            </div>
                          </div>
                        );
                      })}
                    </section>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Panneau latéral */}
        <div className="space-y-6">
          <ImportStatement bankAccountId={account.id} societyId={societyId} />

          <Card className="border-0 shadow-brand bg-card rounded-xl">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
                <Info className="h-4 w-4 text-[var(--color-brand-blue)]" />
                Informations
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="py-2 px-3 rounded-lg bg-muted/50">
                <p className="text-xs text-muted-foreground">Banque</p>
                <p className="text-sm font-medium text-foreground">{account.bankName}</p>
              </div>
              <div className="py-2 px-3 rounded-lg bg-muted/50">
                <p className="text-xs text-muted-foreground">IBAN (masqué)</p>
                <p className="text-sm font-mono text-foreground">{account.ibanMasked}</p>
              </div>
              <div className="py-2 px-3 rounded-lg bg-muted/50">
                <p className="text-xs text-muted-foreground">Solde initial</p>
                <p className="text-sm text-foreground">
                  {account.initialBalance.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
                </p>
              </div>
              {(account.powensAccountId || account.qontoAccountId) && (
                <div className="py-2 px-3 rounded-lg bg-[var(--color-status-positive-bg)]/50">
                  <p className="text-xs text-muted-foreground">
                    {account.qontoAccountId ? "Qonto" : "Open Banking"}
                  </p>
                  <p className="text-sm text-[var(--color-status-positive)] flex items-center gap-1">
                    <RefreshCw className="h-3 w-3" />
                    Sync automatique active
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
