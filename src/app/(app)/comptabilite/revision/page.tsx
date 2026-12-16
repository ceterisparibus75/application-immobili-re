"use client";

import { useEffect, useState, useTransition } from "react";
import { ClipboardCheck, Loader2, Save, SearchCheck } from "lucide-react";
import { toast } from "sonner";

import {
  getAccountReviewBoard,
  getAccountsAnomalyCounts,
  updateAccountReview,
  type AccountReviewBoard,
  type AccountReviewRow,
} from "@/actions/account-review";
import { getFiscalYears, type FiscalYearRow } from "@/actions/accounting";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useSociety } from "@/providers/society-provider";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  applyAccountReviewUpdate,
  filterAccountReviewRows,
  mergeSavedNote,
} from "@/lib/account-review-utils";
import { AnomalyCell } from "./_components/anomaly-cell";
import { AccountReviewStatusBadge } from "@/components/ui/status-badge";
import { ACCOUNT_REVIEW_STATUS_OPTIONS } from "@/lib/labels/accounting-status";

const STATUS_OPTIONS = ACCOUNT_REVIEW_STATUS_OPTIONS;

function selectClassName() {
  return "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";
}

function parseStatus(value: string): AccountReviewRow["status"] | null {
  const option = STATUS_OPTIONS.find((item) => item.value === value);
  return option?.value ?? null;
}

/** Motif affiché sous une révision validée qui n'est plus valable (A161). */
function reviewFreshnessMessage(row: AccountReviewRow): string {
  if (row.freshness === "MOVEMENTS_CHANGED") {
    return row.reviewedAt
      ? `Mouvements modifiés depuis la révision du ${formatDate(row.reviewedAt)}`
      : "Mouvements modifiés depuis la révision";
  }
  return "Révision antérieure au contrôle des mouvements : à revalider";
}

export default function AccountRevisionPage() {
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [fiscalYearId, setFiscalYearId] = useState("");
  const [board, setBoard] = useState<AccountReviewBoard | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [showEmptyAccounts, setShowEmptyAccounts] = useState(false);
  const [cycle, setCycle] = useState("all");
  const [anomalyCounts, setAnomalyCounts] = useState<Record<string, number>>({});
  const [anomalyLoading, setAnomalyLoading] = useState(false);

  useEffect(() => {
    if (!activeSociety?.id) return;
    getFiscalYears(activeSociety.id).then((result) => {
      if (!result.success || !result.data) return;
      setFiscalYears(result.data);
      const current = result.data.find((year) => !year.isClosed) ?? result.data[0];
      if (current) setFiscalYearId(current.id);
    });
  }, [activeSociety?.id]);

  function load(nextFiscalYearId = fiscalYearId) {
    if (!activeSociety?.id || !nextFiscalYearId) return;
    startTransition(async () => {
      const result = await getAccountReviewBoard(activeSociety.id, nextFiscalYearId);
      if (result.success && result.data) {
        setBoard(result.data);
        setNotes(Object.fromEntries(result.data.rows.map((row) => [row.accountId, row.note ?? ""])));
        void loadAnomalyCounts(nextFiscalYearId, result.data.rows);
      } else {
        toast.error(result.error ?? "Erreur lors du chargement de la révision");
      }
    });
  }

  async function loadAnomalyCounts(nextFiscalYearId: string, rows: AccountReviewRow[]) {
    if (!activeSociety?.id) return;
    // Seuls les comptes mouvementés méritent une détection — un compte sans
    // activité ne produit aucune anomalie, inutile de payer la requête.
    const accountIds = rows
      .filter((row) => Math.abs(row.totalDebit) > 0.01 || Math.abs(row.totalCredit) > 0.01)
      .map((row) => row.accountId);
    if (accountIds.length === 0) {
      setAnomalyCounts({});
      return;
    }
    setAnomalyLoading(true);
    setAnomalyCounts({});
    try {
      const result = await getAccountsAnomalyCounts(activeSociety.id, {
        fiscalYearId: nextFiscalYearId,
        accountIds,
      });
      if (result.success && result.data) {
        setAnomalyCounts(result.data.counts);
      }
    } finally {
      setAnomalyLoading(false);
    }
  }

  useEffect(() => {
    load(fiscalYearId);
    // Chargement uniquement quand l'exercice sélectionné change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscalYearId]);

  /**
   * Statut changé : statut + note en cours de la ligne. Note seule : la note, sans statut — le
   * réviseur et la date d'un compte revu restent inchangés (A163). « Revalider » : nouvelle
   * validation explicite.
   */
  function updateRow(
    accountId: string,
    patch: { status?: AccountReviewRow["status"]; note?: string; revalidate?: boolean },
  ) {
    if (!activeSociety?.id || !fiscalYearId || !board) return;
    const row = board.rows.find((item) => item.accountId === accountId);
    if (!row) return;

    const nextNote = patch.note ?? notes[accountId] ?? "";

    startTransition(async () => {
      const result = await updateAccountReview(activeSociety.id, {
        fiscalYearId,
        accountId,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.revalidate ? { revalidate: true } : {}),
        note: nextNote,
        // Mouvements affichés : la validation est refusée s'ils ont changé entre-temps (A161).
        movementsHash: row.movementsHash,
      });
      if (result.success && result.data) {
        const saved = result.data;
        toast.success("Révision mise à jour");
        // Seule la ligne enregistrée est mise à jour : pas de rechargement, les observations
        // en cours des autres comptes sont conservées (A164).
        setBoard((current) => (current ? applyAccountReviewUpdate(current, saved) : current));
        setNotes((current) => mergeSavedNote(current, saved));
      } else {
        toast.error(result.error ?? "Erreur lors de la mise à jour");
      }
    });
  }

  const selectedFiscalYear = fiscalYears.find((year) => year.id === fiscalYearId);
  // Exercice clôturé : révision en lecture seule (A162, refus aussi côté serveur).
  const readOnly = board?.fiscalYearClosed ?? false;
  const visibleRows = board ? filterAccountReviewRows(board.rows, showEmptyAccounts, cycle) : [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <ClipboardCheck className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-semibold">Révision comptable</h1>
            <p className="text-sm text-muted-foreground">
              Suivi de revue des comptes par exercice
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={fiscalYearId}
            onChange={(event) => setFiscalYearId(event.target.value)}
            className={selectClassName() + " w-40"}
          >
            {fiscalYears.map((year) => (
              <option key={year.id} value={year.id}>
                {year.year}
              </option>
            ))}
          </select>
          <Button variant="outline" onClick={() => load()} disabled={isPending || !fiscalYearId}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <SearchCheck className="h-4 w-4" />}
            Actualiser
          </Button>
        </div>
      </div>

      {selectedFiscalYear && (
        <Card className="border-muted bg-muted/20">
          <CardContent className="py-3 text-sm text-muted-foreground">
            Exercice {selectedFiscalYear.year} : {formatDate(selectedFiscalYear.startDate)} au{" "}
            {formatDate(selectedFiscalYear.endDate)}
          </CardContent>
        </Card>
      )}

      {board && readOnly && (
        <div className="rounded-md border border-info-border bg-info-soft p-3 text-sm text-info" role="status">
          Exercice clôturé : la révision des comptes est consultable mais n&apos;est plus modifiable.
        </div>
      )}

      {board && (
        <>
          <div className="grid gap-4 md:grid-cols-4 xl:grid-cols-7">
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">Comptes</p><p className="text-2xl font-bold">{board.stats.total}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">À justifier</p><p className="text-2xl font-bold">{board.stats.todo}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">En cours</p><p className="text-2xl font-bold">{board.stats.inProgress}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">Justifiés</p><p className="text-2xl font-bold">{board.stats.justified}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">Anomalies</p><p className="text-2xl font-bold">{board.stats.issue}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">À revoir</p><p className={board.stats.toRevisit > 0 ? "text-2xl font-bold text-warning" : "text-2xl font-bold"}>{board.stats.toRevisit}</p></CardContent></Card>
            <Card><CardContent className="pt-6"><p className="text-xs text-muted-foreground">Avancement</p><p className="text-2xl font-bold">{board.stats.completionRate} %</p></CardContent></Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Checklist par cycle</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {board.cycleChecklist.map((item) => (
                  <div key={item.cycle} className="rounded-md border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-medium">{item.cycle}</div>
                      <AccountReviewStatusBadge status={item.status} />
                    </div>
                    <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
                      {item.items.map((check) => (
                        <li key={check}>{check}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-base">Comptes à réviser</CardTitle>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <select
                    value={cycle}
                    onChange={(event) => setCycle(event.target.value)}
                    className={selectClassName() + " sm:w-48"}
                  >
                    <option value="all">Tous les cycles</option>
                    {board.cycleStats.map((item) => (
                      <option key={item.cycle} value={item.cycle}>
                        {item.cycle} ({item.reviewed}/{item.total})
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={showEmptyAccounts}
                      onChange={(event) => setShowEmptyAccounts(event.target.checked)}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                    Afficher les comptes sans mouvement
                  </label>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">Compte</TableHead>
                      <TableHead className="w-36">Cycle</TableHead>
                      <TableHead>Intitulé</TableHead>
                      <TableHead className="text-right">Solde</TableHead>
                      <TableHead className="w-40">Anomalies</TableHead>
                      <TableHead className="w-36">Statut</TableHead>
                      <TableHead className="min-w-72">Note</TableHead>
                      <TableHead className="w-28 text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                          Aucun compte mouvementé sur cet exercice
                        </TableCell>
                      </TableRow>
                    )}
                    {visibleRows.map((row) => (
                      <TableRow key={row.accountId}>
                        <TableCell className="font-mono text-sm font-medium">{row.code}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{row.cycle}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{row.label}</div>
                          <div className="text-xs text-muted-foreground">
                            Débit {formatCurrency(row.totalDebit)} · Crédit {formatCurrency(row.totalCredit)}
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-mono">{formatCurrency(row.balance)}</TableCell>
                        <TableCell>
                          {activeSociety?.id && (
                            anomalyLoading && anomalyCounts[row.accountId] === undefined ? (
                              <span className="text-xs text-muted-foreground">Analyse…</span>
                            ) : (
                              <AnomalyCell
                                societyId={activeSociety.id}
                                accountId={row.accountId}
                                accountCode={row.code}
                                accountLabel={row.label}
                                fiscalYearId={fiscalYearId}
                                initialCount={anomalyCounts[row.accountId] ?? 0}
                              />
                            )
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="space-y-2">
                            <AccountReviewStatusBadge status={row.status} />
                            {row.status === "REVIEWED" && row.freshness !== "CURRENT" && (
                              <div className="space-y-1 rounded-md border border-warning-border bg-warning-soft p-2 text-xs text-warning" role="status">
                                <p>{reviewFreshnessMessage(row)}</p>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-7"
                                  onClick={() => updateRow(row.accountId, { status: "REVIEWED", revalidate: true })}
                                  disabled={isPending || readOnly}
                                >
                                  Revalider
                                </Button>
                              </div>
                            )}
                            <select
                              value={row.status}
                              onChange={(event) => {
                                const status = parseStatus(event.target.value);
                                if (status) updateRow(row.accountId, { status });
                              }}
                              className={selectClassName()}
                              disabled={isPending || readOnly}
                            >
                              {STATUS_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Textarea
                            value={notes[row.accountId] ?? ""}
                            onChange={(event) => setNotes((current) => ({ ...current, [row.accountId]: event.target.value }))}
                            className="min-h-20 text-sm"
                            placeholder="Observation, pièce manquante, justification..."
                            readOnly={readOnly}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => updateRow(row.accountId, { note: notes[row.accountId] ?? "" })}
                            disabled={isPending || readOnly}
                          >
                            <Save className="h-4 w-4" />
                            Note
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
