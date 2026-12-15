import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getFullSession } from "@/lib/auth-session";
import { getEffectivePermissions, hasMinRole, requireSocietyAccess } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  BookOpen, Plus, Scale, Archive, FileBarChart, PenLine,
  List, TrendingUp, AlertTriangle, CheckCircle2, Clock, Calculator, ClipboardCheck, Link2, FileSpreadsheet,
  BookMarked, Landmark, Boxes,
} from "lucide-react";
import Link from "next/link";
import { formatCurrency, formatDate } from "@/lib/utils";
import { ValidateDraftJournalEntriesButton } from "./_components/validate-draft-journal-entries-button";
import { ValidateJournalEntryButton } from "./_components/validate-journal-entry-button";
import { DeleteJournalEntryButton } from "./_components/delete-journal-entry-button";
import { LinkJournalEntryDocumentSelect } from "./_components/link-journal-entry-document-select";
import { BackfillAdminTools } from "./_components/backfill-button";
import { ACCOUNTING_JOURNAL_LABELS, isAccountingJournalType } from "@/lib/accounting-journals";
import { getBankTransactionSourceLink } from "@/lib/accounting-bank-source";

export const metadata = { title: "Comptabilité" };

const STATUS_COLORS: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  BROUILLON: "secondary", VALIDEE: "default", CLOTUREE: "outline",
};

function getJournalLabel(journalType: string): string {
  return isAccountingJournalType(journalType) ? ACCOUNTING_JOURNAL_LABELS[journalType] : journalType;
}

export default async function ComptabilitePage() {
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();

  if (!societyId || !session?.user?.id) return null;

  try {
    await requireSocietyAccess(session.user.id, societyId);
  } catch {
    return null;
  }

  // Seuil pour détecter les exercices "stale" : terminés depuis plus de 90 jours
  // sans être clôturés. Utilisé pour l'alerte orange en tête de dashboard.
  const staleFiscalYearThreshold = new Date();
  staleFiscalYearThreshold.setDate(staleFiscalYearThreshold.getDate() - 90);

  const [
    entries,
    draftEntries,
    accountCount,
    fiscalYear,
    stats,
    documents,
    openBalanceTotals,
    staleFiscalYearCount,
  ] = await Promise.all([
    prisma.journalEntry.findMany({
      where: { societyId },
      include: {
        lines: { select: { debit: true, credit: true } },
        document: { select: { id: true, fileName: true, storagePath: true, fileUrl: true } },
        bankTransaction: { select: { bankAccountId: true, transactionDate: true, amount: true } },
      },
      orderBy: { entryDate: "desc" },
      take: 20,
    }),
    prisma.journalEntry.findMany({
      where: { societyId, status: "BROUILLON" },
      include: {
        lines: { select: { debit: true, credit: true } },
        document: { select: { id: true, fileName: true, storagePath: true, fileUrl: true } },
        bankTransaction: { select: { bankAccountId: true, transactionDate: true, amount: true } },
      },
      orderBy: { entryDate: "asc" },
      take: 10,
    }),
    prisma.accountingAccount.count({ where: { societyId, isActive: true } }),
    prisma.fiscalYear.findFirst({
      where: { societyId, isClosed: false },
      orderBy: { year: "desc" },
    }),
    prisma.journalEntry.groupBy({
      by: ["status"],
      where: { societyId },
      _count: { id: true },
    }),
    prisma.document.findMany({
      where: { societyId, deletedAt: null },
      select: { id: true, fileName: true, category: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    // Balance des exercices non clôturés : somme débit/crédit sur toutes les
    // lignes rattachées à un JournalEntry dont le FiscalYear est ouvert.
    // Indexé via @@index([societyId, fiscalYearId]) sur JournalEntry.
    prisma.journalEntryLine.aggregate({
      _sum: { debit: true, credit: true },
      where: {
        journalEntry: {
          societyId,
          fiscalYear: { isClosed: false },
        },
      },
    }),
    // Exercices terminés il y a plus de 90 jours mais toujours non clôturés.
    prisma.fiscalYear.count({
      where: {
        societyId,
        isClosed: false,
        endDate: { lt: staleFiscalYearThreshold },
      },
    }),
  ]);

  const openBalanceDebit = openBalanceTotals._sum.debit ?? 0;
  const openBalanceCredit = openBalanceTotals._sum.credit ?? 0;
  const openBalanceDelta = openBalanceDebit - openBalanceCredit;
  const openBalanceUnbalanced = Math.abs(openBalanceDelta) > 0.01;

  const brouillonCount = stats.find(s => s.status === "BROUILLON")?._count.id ?? 0;
  const valideeCount = stats.find(s => s.status === "VALIDEE")?._count.id ?? 0;
  const totalEntries = stats.reduce((s, r) => s + r._count.id, 0);

  // ADMIN_SOCIETE+ : accès aux outils de rattrapage comptable
  const effectivePerms = await getEffectivePermissions(session.user.id, societyId);
  const isAdmin = effectivePerms ? hasMinRole(effectivePerms.role, "ADMIN_SOCIETE") : false;
  // Le comptable accède au seul reclassement des produits par nature.
  const isComptable = effectivePerms?.role === "COMPTABLE";

  const quickActions = [
    { href: "/comptabilite/nouvelle-ecriture", icon: PenLine, label: "Saisir une écriture", color: "text-blue-600" },
    { href: "/comptabilite/journaux", icon: BookMarked, label: "Journaux", color: "text-sky-600" },
    { href: "/comptabilite/grand-livre", icon: BookOpen, label: "Grand Livre", color: "text-purple-600" },
    { href: "/comptabilite/balance", icon: Scale, label: "Balance", color: "text-[var(--color-status-positive)]" },
    { href: "/comptabilite/plan-comptable", icon: List, label: "Plan comptable", color: "text-[var(--color-status-caution)]" },
    { href: "/comptabilite/tva", icon: Calculator, label: "Contrôle TVA", color: "text-cyan-600" },
    { href: "/comptabilite/immobilisations", icon: Boxes, label: "Immobilisations", color: "text-amber-600" },
    { href: "/comptabilite/revision", icon: ClipboardCheck, label: "Révision", color: "text-emerald-600" },
    { href: "/comptabilite/lettrage", icon: Link2, label: "Lettrage", color: "text-indigo-600" },
    { href: "/comptabilite/etats-annuels", icon: FileSpreadsheet, label: "États annuels", color: "text-rose-600" },
    { href: "/comptabilite/exports", icon: FileBarChart, label: "Export FEC", color: "text-slate-600" },
    { href: "/comptabilite/cloture", icon: Archive, label: "Exercices", color: "text-[var(--color-status-negative)]" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BookOpen className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-semibold">Comptabilité</h1>
            {fiscalYear && (
              <p className="text-sm text-muted-foreground">Exercice {fiscalYear.year} en cours</p>
            )}
          </div>
        </div>
        <Button asChild>
          <Link href="/comptabilite/nouvelle-ecriture">
            <Plus className="h-4 w-4 mr-1" />Nouvelle écriture
          </Link>
        </Button>
      </div>

      {/* Alertes critiques — visibles en tête de page */}
      {(openBalanceUnbalanced || staleFiscalYearCount > 0) && (
        <div className="space-y-2">
          {openBalanceUnbalanced && (
            <div className="flex items-start gap-3 p-3 rounded-lg border border-[var(--color-status-negative)]/40 bg-[var(--color-status-negative-bg)] text-sm text-[var(--color-status-negative)]">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <strong>Balance de l&apos;exercice en cours : déséquilibre de {formatCurrency(Math.abs(openBalanceDelta))}</strong>
                {" — vérifier les écritures."}
                <div className="text-xs mt-1 opacity-80">
                  Total débit {formatCurrency(openBalanceDebit)} / Total crédit {formatCurrency(openBalanceCredit)}.
                </div>
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/comptabilite/balance">Voir la balance</Link>
              </Button>
            </div>
          )}
          {staleFiscalYearCount > 0 && (
            <div className="flex items-start gap-3 p-3 rounded-lg border border-[var(--color-status-caution)]/40 bg-[var(--color-status-caution-bg)] text-sm text-[var(--color-status-caution)]">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <strong>{staleFiscalYearCount} exercice(s)</strong> terminé(s) depuis plus de 90 jours à clôturer.
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link href="/comptabilite/cloture">Gérer les exercices</Link>
              </Button>
            </div>
          )}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <TrendingUp className="h-8 w-8 text-blue-600 flex-shrink-0" />
            <div>
              <div className="text-2xl font-bold">{totalEntries}</div>
              <div className="text-xs text-muted-foreground">Écritures au total</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <Clock className="h-8 w-8 text-[var(--color-status-caution)] flex-shrink-0" />
            <div>
              <div className="text-2xl font-bold">{brouillonCount}</div>
              <div className="text-xs text-muted-foreground">En brouillon</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <CheckCircle2 className="h-8 w-8 text-[var(--color-status-positive)] flex-shrink-0" />
            <div>
              <div className="text-2xl font-bold">{valideeCount}</div>
              <div className="text-xs text-muted-foreground">Validées</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <List className="h-8 w-8 text-purple-600 flex-shrink-0" />
            <div>
              <div className="text-2xl font-bold">{accountCount}</div>
              <div className="text-xs text-muted-foreground">Comptes actifs</div>
            </div>
          </CardContent>
        </Card>
      </div>
      {brouillonCount > 0 && (
        <div className="flex items-center gap-2 p-3 bg-[var(--color-status-caution-bg)] border border-[var(--color-status-caution)]/30 rounded-lg text-sm text-[var(--color-status-caution)]">
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          <span><strong>{brouillonCount} écriture(s)</strong> sont en brouillon et doivent être validées avant la clôture de l&apos;exercice.</span>
        </div>
      )}
      {draftEntries.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between py-3">
            <CardTitle className="text-base">Écritures à valider</CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="secondary">{draftEntries.length} affichée(s)</Badge>
              <ValidateDraftJournalEntriesButton societyId={societyId} entryIds={draftEntries.map((entry) => entry.id)} />
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-24">Date</TableHead>
                    <TableHead className="w-20">Pièce</TableHead>
                    <TableHead className="w-20">Journal</TableHead>
                    <TableHead>Libellé</TableHead>
                    <TableHead className="w-52">Justificatif</TableHead>
                    <TableHead className="text-right w-28">Montant</TableHead>
                    <TableHead className="text-right w-64">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {draftEntries.map((entry) => {
                    const total = entry.lines.reduce((sum, line) => sum + line.debit, 0);
                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="font-mono text-xs">{formatDate(entry.entryDate)}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{entry.piece ?? "—"}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-xs font-mono">
                            {getJournalLabel(entry.journalType)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm max-w-64">
                          <div className="truncate">{entry.label}</div>
                          {entry.bankTransaction && (
                            <Button variant="link" size="sm" className="h-auto p-0 text-xs" asChild>
                              <Link href={getBankTransactionSourceLink(entry.bankTransaction)}>
                                <Landmark className="h-3 w-3" />
                                Transaction bancaire
                              </Link>
                            </Button>
                          )}
                        </TableCell>
                        <TableCell>
                          <LinkJournalEntryDocumentSelect
                            societyId={societyId}
                            entryId={entry.id}
                            currentDocumentId={entry.document?.id ?? null}
                            documents={documents}
                          />
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm">{formatCurrency(total)}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button variant="outline" size="sm" asChild>
                              <Link href={`/comptabilite/ecritures/${entry.id}/modifier`}>
                                <PenLine className="h-3 w-3" />
                                Modifier
                              </Link>
                            </Button>
                            <ValidateJournalEntryButton societyId={societyId} entryId={entry.id} />
                            <DeleteJournalEntryButton societyId={societyId} entryId={entry.id} />
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
      {/* Accès rapides */}
      <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
        {quickActions.map(action => (
          <Link key={action.href} href={action.href}>
            <Card className="hover:bg-muted/50 transition-colors cursor-pointer h-full">
              <CardContent className="pt-4 flex flex-col items-center gap-2 text-center">
                <action.icon className={`h-6 w-6 ${action.color}`} />
                <span className="text-xs font-medium">{action.label}</span>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
      {/* Dernières écritures */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between py-3">
          <CardTitle className="text-base">Dernières écritures</CardTitle>
          <Button variant="outline" size="sm" asChild>
            <Link href="/comptabilite/grand-livre">Voir le grand livre</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Date</TableHead>
                  <TableHead className="w-20">Pièce</TableHead>
                  <TableHead className="w-20">Journal</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead className="w-52">Justificatif</TableHead>
                  <TableHead className="text-right w-28">Montant</TableHead>
                  <TableHead className="w-24">Statut</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                      Aucune écriture — <Link href="/comptabilite/nouvelle-ecriture" className="underline">Saisir la première</Link>
                    </TableCell>
                  </TableRow>
                )}
                {entries.map(e => {
                  const total = e.lines.reduce((s, l) => s + l.debit, 0);
                  return (
                    <TableRow key={e.id}>
                      <TableCell className="font-mono text-xs">{formatDate(e.entryDate)}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">{e.piece ?? "—"}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs font-mono">
                          {getJournalLabel(e.journalType)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm max-w-64">
                        <div className="truncate">{e.label}</div>
                        {e.bankTransaction && (
                          <Button variant="link" size="sm" className="h-auto p-0 text-xs" asChild>
                            <Link href={getBankTransactionSourceLink(e.bankTransaction)}>
                              <Landmark className="h-3 w-3" />
                              Transaction bancaire
                            </Link>
                          </Button>
                        )}
                      </TableCell>
                      <TableCell>
                        <LinkJournalEntryDocumentSelect
                          societyId={societyId}
                          entryId={e.id}
                          currentDocumentId={e.document?.id ?? null}
                          documents={documents}
                        />
                      </TableCell>
                      <TableCell className="text-right font-mono text-sm">{formatCurrency(total)}</TableCell>
                      <TableCell>
                        <Badge variant={STATUS_COLORS[e.status] ?? "secondary"} className="text-xs">
                          {e.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      {/* Info exercice */}
      {fiscalYear && (
        <Card className="border-muted bg-muted/20">
          <CardContent className="py-3 flex items-center justify-between text-sm">
            <span className="text-muted-foreground">
              Exercice <strong>{fiscalYear.year}</strong> — du {formatDate(fiscalYear.startDate)} au {formatDate(fiscalYear.endDate)}
            </span>
            <Button variant="outline" size="sm" asChild>
              <Link href="/comptabilite/cloture">Gérer les exercices</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Outils admin — rattrapages ADMIN_SOCIETE+, reclassement aussi au comptable */}
      {(isAdmin || isComptable) && (
        <BackfillAdminTools societyId={societyId} canBackfill={isAdmin} />
      )}
    </div>
  );
}
