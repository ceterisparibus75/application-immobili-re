import { getBankOperationsDashboard, type BankAccountingAnomaly } from "@/actions/bank-dashboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  GitMerge,
  Link2,
  Plus,
  RefreshCw,
  ShieldCheck,
  WalletCards,
} from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import SyncAllButton from "./_components/sync-all-button";
import { SyncHealthBanner } from "./_components/sync-health-banner";
import { getBankSyncHealthAlerts } from "@/lib/bank-sync-health";
import { requirePageSocietyAccess } from "@/lib/active-society";

export const metadata = { title: "Banque" };

const PROVIDER_LABELS: Record<string, string> = {
  POWENS: "Powens",
  QONTO: "Qonto",
  MANUAL: "Manuel",
  OTHER: "Autre",
};

const ANOMALY_VARIANTS: Record<BankAccountingAnomaly["severity"], "secondary" | "warning" | "destructive"> = {
  info: "secondary",
  warning: "warning",
  critical: "destructive",
};

function statusBadgeVariant(status: string): "success" | "warning" | "secondary" | "destructive" {
  if (status === "active" || status === "manual") return "success";
  if (status === "pending") return "warning";
  if (status === "error" || status === "expired") return "destructive";
  return "secondary";
}

function formatSignedCurrency(value: number): string {
  return `${value > 0 ? "+" : ""}${formatCurrency(value)}`;
}

export default async function BanquePage() {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));

  if (!societyId) redirect("/societes");

  const [dashboard, syncHealthAlerts] = await Promise.all([
    getBankOperationsDashboard(societyId),
    getBankSyncHealthAlerts(societyId),
  ]);
  if (!dashboard) redirect("/societes");

  const hasAccounts = dashboard.accountRows.length > 0;
  const totalActions =
    dashboard.actionQueues.unreconciledTransactions +
    dashboard.actionQueues.uncategorizedTransactions +
    dashboard.actionQueues.missingBankJournalEntries +
    dashboard.actionQueues.supplierInvoicesToPay +
    dashboard.actionQueues.supplierPaymentsToReconcile +
    dashboard.actionQueues.bankingConnectionsAttention;
  const latestSyncAt = dashboard.accountRows.reduce<Date | null>((latest, account) => {
    if (!account.lastSyncAt) return latest;
    if (!latest || account.lastSyncAt.getTime() > latest.getTime()) return account.lastSyncAt;
    return latest;
  }, null);
  const accountToProcess = dashboard.accountRows
    .filter((account) => account.unreconciledCount > 0 || account.missingJournalEntryCount > 0)
    .sort(
      (a, b) =>
        b.unreconciledCount +
        b.missingJournalEntryCount -
        (a.unreconciledCount + a.missingJournalEntryCount)
    )[0];
  const connectedPartnerCount = dashboard.partnerFlows.filter((partner) => partner.provider !== "MANUAL").length;
  const connectionsAttention = dashboard.actionQueues.bankingConnectionsAttention;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Pilotage banque</h1>
          <p className="text-muted-foreground">
            Flux, rapprochement comptable, partenaires bancaires et paiements fournisseurs sur les 30 derniers jours.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/banque/factures-fournisseurs">
              <Building2 className="h-4 w-4" />
              Fournisseurs
            </Link>
          </Button>
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/banque/controle-comptable">
              <ShieldCheck className="h-4 w-4" />
              Contrôle
            </Link>
          </Button>
          {hasAccounts && <SyncAllButton societyId={societyId} />}
          <Button asChild className="bg-brand-gradient-soft hover:opacity-90 text-white rounded-lg gap-1.5">
            <Link href="/banque/nouveau-compte">
              <Plus className="h-4 w-4" />
              Nouveau compte
            </Link>
          </Button>
        </div>
      </div>

      {syncHealthAlerts.length > 0 && <SyncHealthBanner alerts={syncHealthAlerts} />}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-xl bg-card p-5 shadow-brand">
          <p className="text-xs text-muted-foreground">Solde bancaire</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{formatCurrency(dashboard.kpis.totalBalance)}</p>
          <p className="mt-1 text-xs text-muted-foreground">{dashboard.accountingControl.bankAccountCount} compte{dashboard.accountingControl.bankAccountCount !== 1 ? "s" : ""}</p>
        </div>
        <div className="rounded-xl bg-card p-5 shadow-brand">
          <div className="flex items-center gap-2">
            <ArrowDownRight className="h-4 w-4 text-success" />
            <p className="text-xs text-muted-foreground">Entrées période</p>
          </div>
          <p className="mt-1 text-xl font-bold tabular-nums text-success">
            {formatSignedCurrency(dashboard.kpis.periodCredits)}
          </p>
        </div>
        <div className="rounded-xl bg-card p-5 shadow-brand">
          <div className="flex items-center gap-2">
            <ArrowUpRight className="h-4 w-4 text-danger" />
            <p className="text-xs text-muted-foreground">Sorties période</p>
          </div>
          <p className="mt-1 text-xl font-bold tabular-nums text-danger">
            {formatCurrency(dashboard.kpis.periodDebits)}
          </p>
        </div>
        <div className="rounded-xl bg-card p-5 shadow-brand">
          <p className="text-xs text-muted-foreground">Flux net</p>
          <p className={`mt-1 text-xl font-bold tabular-nums ${dashboard.kpis.periodNet >= 0 ? "text-success" : "text-danger"}`}>
            {formatSignedCurrency(dashboard.kpis.periodNet)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{dashboard.kpis.transactionCount} opération{dashboard.kpis.transactionCount !== 1 ? "s" : ""}</p>
        </div>
        <div className="rounded-xl bg-card p-5 shadow-brand">
          <p className="text-xs text-muted-foreground">À traiter</p>
          <p className={`mt-1 text-2xl font-bold tabular-nums ${totalActions > 0 ? "text-warning" : "text-success"}`}>
            {totalActions}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{dashboard.kpis.reconciliationRate}% rapproché</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-6">
        <Link href={hasAccounts ? `/banque/${dashboard.accountRows[0]?.id}/rapprochement` : "/banque/nouveau-compte"}>
          <Card className="h-full border-0 bg-card shadow-brand transition-shadow hover:shadow-brand-lg">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">Transactions à rapprocher</p>
                <p className="text-2xl font-bold text-warning">{dashboard.actionQueues.unreconciledTransactions}</p>
              </div>
              <GitMerge className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
        <Card className="h-full border-0 bg-card shadow-brand">
          <CardContent className="flex items-center justify-between p-4">
            <div>
              <p className="text-sm font-medium">À catégoriser</p>
              <p className="text-2xl font-bold">{dashboard.actionQueues.uncategorizedTransactions}</p>
            </div>
            <BarChart3 className="h-5 w-5 text-muted-foreground" />
          </CardContent>
        </Card>
        <Link href="/comptabilite">
          <Card className="h-full border-0 bg-card shadow-brand transition-shadow hover:shadow-brand-lg">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">BQUE manquantes</p>
                <p className="text-2xl font-bold">{dashboard.actionQueues.missingBankJournalEntries}</p>
              </div>
              <FileText className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
        <Link href="/banque/factures-fournisseurs?status=VALIDATED">
          <Card className="h-full border-0 bg-card shadow-brand transition-shadow hover:shadow-brand-lg">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">Fournisseurs à payer</p>
                <p className="text-2xl font-bold">{dashboard.actionQueues.supplierInvoicesToPay}</p>
              </div>
              <WalletCards className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
        <Link href={hasAccounts ? `/banque/${dashboard.accountRows[0]?.id}/rapprochement` : "/banque/factures-fournisseurs"}>
          <Card className="h-full border-0 bg-card shadow-brand transition-shadow hover:shadow-brand-lg">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">Fournisseurs à rapprocher</p>
                <p className="text-2xl font-bold">{dashboard.actionQueues.supplierPaymentsToReconcile}</p>
              </div>
              <Link2 className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
        <Link href="/banque/partenaires">
          <Card className="h-full border-0 bg-card shadow-brand transition-shadow hover:shadow-brand-lg">
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">Connexions à vérifier</p>
                <p className="text-2xl font-bold">{dashboard.actionQueues.bankingConnectionsAttention}</p>
              </div>
              <RefreshCw className="h-5 w-5 text-muted-foreground" />
            </CardContent>
          </Card>
        </Link>
      </div>

      <Card className="border-0 bg-card shadow-brand">
        <CardContent className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg bg-muted/40 p-4">
            <p className="text-xs font-medium uppercase text-muted-foreground">Priorité du jour</p>
            {accountToProcess ? (
              <>
                <p className="mt-2 font-semibold">{accountToProcess.accountName}</p>
                <p className="text-sm text-muted-foreground">{accountToProcess.bankName}</p>
                <Button asChild variant="outline" size="sm" className="mt-3 gap-1.5">
                  <Link href={`/banque/${accountToProcess.id}/rapprochement`}>
                    Rapprocher
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </>
            ) : (
              <>
                <p className="mt-2 font-semibold text-success">Aucun compte en attente</p>
                <p className="text-sm text-muted-foreground">Les flux sont à jour sur la période.</p>
              </>
            )}
          </div>
          <div className="rounded-lg bg-muted/40 p-4">
            <p className="text-xs font-medium uppercase text-muted-foreground">Dernière synchro</p>
            <p className="mt-2 text-lg font-semibold">{latestSyncAt ? formatDate(latestSyncAt) : "Non initialisée"}</p>
            <p className="text-sm text-muted-foreground">
              {hasAccounts
                ? `${dashboard.accountingControl.bankAccountCount} compte${dashboard.accountingControl.bankAccountCount !== 1 ? "s" : ""} suivi${dashboard.accountingControl.bankAccountCount !== 1 ? "s" : ""}`
                : "Ajoutez un compte pour démarrer"}
            </p>
          </div>
          <div className="rounded-lg bg-muted/40 p-4">
            <p className="text-xs font-medium uppercase text-muted-foreground">Connexions</p>
            <p className={`mt-2 text-lg font-semibold ${connectionsAttention > 0 ? "text-warning" : ""}`}>
              {connectionsAttention > 0 ? `${connectionsAttention} à vérifier` : "Stables"}
            </p>
            <p className="text-sm text-muted-foreground">
              {connectedPartnerCount} partenaire{connectedPartnerCount !== 1 ? "s" : ""} connecté{connectedPartnerCount !== 1 ? "s" : ""}
            </p>
          </div>
          <div className="rounded-lg bg-muted/40 p-4">
            <p className="text-xs font-medium uppercase text-muted-foreground">Période analysée</p>
            <p className="mt-2 text-lg font-semibold">
              {formatDate(dashboard.periodStart)} - {formatDate(dashboard.periodEnd)}
            </p>
            <p className="text-sm text-muted-foreground">
              {dashboard.kpis.transactionCount} opération{dashboard.kpis.transactionCount !== 1 ? "s" : ""} importée{dashboard.kpis.transactionCount !== 1 ? "s" : ""}
            </p>
          </div>
        </CardContent>
      </Card>

      <section className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="min-w-0 border-0 bg-card shadow-brand xl:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Comptes et flux</CardTitle>
          </CardHeader>
          <CardContent>
            <Table className="max-md:block max-md:[&_tbody]:block max-md:[&_tr]:block max-md:[&_tr]:py-2 max-md:[&_td]:flex max-md:[&_td]:flex-wrap max-md:[&_td]:justify-between max-md:[&_td]:gap-x-2 max-md:[&_td]:px-0 max-md:[&_td]:py-1 max-md:[&_td]:[overflow-wrap:anywhere]">
              <TableHeader className="max-md:sr-only">
                <TableRow>
                  <TableHead>Compte</TableHead>
                  <TableHead>Partenaire</TableHead>
                  <TableHead className="text-right">Solde</TableHead>
                  <TableHead className="text-right">Entrées</TableHead>
                  <TableHead className="text-right">Sorties</TableHead>
                  <TableHead className="text-right">À rapprocher</TableHead>
                  <TableHead><span className="sr-only">Action</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dashboard.accountRows.map((account) => (
                  <TableRow key={account.id}>
                    <TableCell>
                      <div>
                        <Link href={`/banque/${account.id}`} className="font-medium hover:underline">
                          {account.accountName}
                        </Link>
                        <p className="text-xs text-muted-foreground">{account.bankName}</p>
                      </div>
                    </TableCell>
                    <TableCell>
                      <span className="text-sm font-normal text-muted-foreground md:hidden" aria-hidden="true">Partenaire</span>
                      <Badge variant={statusBadgeVariant(account.status)}>{PROVIDER_LABELS[account.provider]}</Badge>
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      <span className="text-sm font-normal text-muted-foreground md:hidden" aria-hidden="true">Solde</span>
                      {formatCurrency(account.currentBalance)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-success">
                      <span className="text-sm font-normal text-muted-foreground md:hidden" aria-hidden="true">Entrées</span>
                      {formatSignedCurrency(account.periodCredits)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-danger">
                      <span className="text-sm font-normal text-muted-foreground md:hidden" aria-hidden="true">Sorties</span>
                      {formatCurrency(account.periodDebits)}
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="text-sm font-normal text-muted-foreground md:hidden" aria-hidden="true">À rapprocher</span>
                      <span className={account.unreconciledCount > 0 ? "font-semibold text-warning" : "text-muted-foreground"}>
                        {account.unreconciledCount}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild variant="ghost" size="sm" className="max-md:min-h-11 max-md:w-full max-md:bg-muted">
                        <Link href={`/banque/${account.id}/rapprochement`}>Rapprocher</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {dashboard.accountRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      Aucun compte bancaire. Ajoutez un compte pour activer le cockpit.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="min-w-0 border-0 bg-card shadow-brand">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
              <span>Contrôle comptable</span>
              <Link href="/banque/controle-comptable" className="text-xs font-normal text-muted-foreground hover:text-foreground">
                Détail
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg bg-muted/50 p-3 [overflow-wrap:anywhere]">
                <p className="text-xs text-muted-foreground">Solde 512</p>
                <p className="font-semibold tabular-nums">{formatCurrency(dashboard.accountingControl.accountingBankBalance)}</p>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 [overflow-wrap:anywhere]">
                <p className="text-xs text-muted-foreground">Écart</p>
                <p className={`font-semibold tabular-nums ${Math.abs(dashboard.accountingControl.bankToAccountingDelta) > 0.01 ? "text-danger" : "text-success"}`}>
                  {formatCurrency(dashboard.accountingControl.bankToAccountingDelta)}
                </p>
              </div>
            </div>
            <div className="space-y-2">
              {dashboard.accountingControl.anomalies.map((anomaly) => (
                <div key={anomaly.code} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
                  <div className="flex items-center gap-2">
                    {anomaly.severity === "critical" ? (
                      <AlertTriangle className="h-4 w-4 text-danger" />
                    ) : (
                      <Clock className="h-4 w-4 text-warning" />
                    )}
                    <p className="text-sm">{anomaly.label}</p>
                  </div>
                  <Badge variant={ANOMALY_VARIANTS[anomaly.severity]}>{anomaly.count}</Badge>
                </div>
              ))}
              {dashboard.accountingControl.anomalies.length === 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-border/70 p-3 text-sm text-success">
                  <ShieldCheck className="h-4 w-4" />
                  Aucun écart opérationnel détecté sur la période.
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Paiements fournisseurs</h2>
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link href="/banque/factures-fournisseurs">
              Registre fournisseurs
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <Card className="border-0 bg-card shadow-brand">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">À payer</p>
              <p className="mt-1 text-xl font-bold tabular-nums">{formatCurrency(dashboard.supplierPaymentControl.toPayAmount)}</p>
              <p className="text-xs text-muted-foreground">{dashboard.supplierPaymentControl.toPayCount} facture{dashboard.supplierPaymentControl.toPayCount !== 1 ? "s" : ""}</p>
            </CardContent>
          </Card>
          <Card className="border-0 bg-card shadow-brand">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Retards fournisseurs</p>
              <p className={`mt-1 text-xl font-bold tabular-nums ${dashboard.supplierPaymentControl.overdueCount > 0 ? "text-danger" : "text-success"}`}>
                {formatCurrency(dashboard.supplierPaymentControl.overdueAmount)}
              </p>
              <p className="text-xs text-muted-foreground">{dashboard.supplierPaymentControl.overdueCount} échéance{dashboard.supplierPaymentControl.overdueCount !== 1 ? "s" : ""}</p>
            </CardContent>
          </Card>
          <Card className="border-0 bg-card shadow-brand">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Paiements à rapprocher</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-warning">
                {formatCurrency(dashboard.supplierPaymentControl.toReconcileAmount)}
              </p>
              <p className="text-xs text-muted-foreground">{dashboard.supplierPaymentControl.toReconcileCount} paiement{dashboard.supplierPaymentControl.toReconcileCount !== 1 ? "s" : ""}</p>
            </CardContent>
          </Card>
        </div>
        <Card className="border-0 bg-card shadow-brand">
          <CardContent className="p-0">
            <div className="divide-y divide-border/60">
              {dashboard.supplierPayments.slice(0, 8).map((invoice) => (
                <div key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <Link href={`/banque/factures-fournisseurs/${invoice.id}`} className="font-medium hover:underline">
                      {invoice.supplierName}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {invoice.dueDate ? `Échéance ${formatDate(invoice.dueDate)}` : "Échéance non renseignée"}
                      {invoice.paymentMethod && ` · ${invoice.paymentMethod}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold tabular-nums">{formatCurrency(invoice.amountTTC)}</span>
                    {invoice.needsPayment && <Badge variant="warning">À payer</Badge>}
                    {invoice.needsBankReconciliation && <Badge variant="warning">À rapprocher</Badge>}
                    {!invoice.needsPayment && !invoice.needsBankReconciliation && (
                      <Badge variant="success" className="gap-1">
                        <CheckCircle2 className="h-3 w-3" />
                        Traité
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
              {dashboard.supplierPayments.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  Aucun paiement fournisseur à traiter.
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
