"use client";

import { useEffect, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Link2, Loader2, RefreshCw, Search, Unlink2 } from "lucide-react";
import { toast } from "sonner";

import { getAccounts, type AccountRow } from "@/actions/accounting";
import {
  getLetteredGroups,
  getLetteringSuggestions,
  getUnletteredEntries,
  letterEntries,
  unletterEntries,
  type LetteredGroup,
  type LetteringSuggestion,
} from "@/actions/lettering";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useSociety } from "@/providers/society-provider";
import { formatCurrency, formatDate } from "@/lib/utils";

type UnletteredLine = {
  id: string;
  debit: number;
  credit: number;
  label: string | null;
  entryDate: Date;
  piece: string | null;
  entryLabel: string;
};

type LineFilters = {
  search: string;
  amount: string;
  dateFrom: string;
  dateTo: string;
  side: "ALL" | "DEBIT" | "CREDIT";
};

const PAGE_SIZE = 100;
const EMPTY_FILTERS: LineFilters = { search: "", amount: "", dateFrom: "", dateTo: "", side: "ALL" };

function toCents(value: number): number {
  return Math.round(value * 100);
}

function parseAmount(value: string): number | undefined {
  const normalized = value.replace(/\s/g, "").replace(",", ".");
  if (!normalized) return undefined;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : undefined;
}

function selectClassName() {
  return "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";
}

export default function LetteringPage() {
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [accountId, setAccountId] = useState("");
  const [lines, setLines] = useState<UnletteredLine[]>([]);
  const [letteredGroups, setLetteredGroups] = useState<LetteredGroup[]>([]);
  const [suggestions, setSuggestions] = useState<LetteringSuggestion[]>([]);
  // Sélection conservée d'une page à l'autre : les lignes choisies sont
  // gardées avec leurs montants (le total ne dépend pas de la page affichée).
  const [selectedLines, setSelectedLines] = useState<UnletteredLine[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState<LineFilters>(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<LineFilters>(EMPTY_FILTERS);
  const [suggestionTotal, setSuggestionTotal] = useState(0);
  const [requestedAccountId, setRequestedAccountId] = useState<string | null>();
  const [allowImbalance, setAllowImbalance] = useState(false);
  const [imbalanceReason, setImbalanceReason] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRequestedAccountId(new URLSearchParams(window.location.search).get("accountId"));
  }, []);

  useEffect(() => {
    if (!activeSociety?.id || requestedAccountId === undefined) return;
    getAccounts(activeSociety.id).then((result) => {
      if (!result.success || !result.data) return;
      // Exclure les comptes de résultat (classes 6 et 7) qui ne se lettrent pas.
      // Garder les classes 1, 2, 3, 4, 5.
      const eligibleAccounts = result.data.filter(
        (account) => !account.code.startsWith("6") && !account.code.startsWith("7")
      );
      setAccounts(eligibleAccounts);
      const requestedAccount = eligibleAccounts.find((account) => account.id === requestedAccountId);
      if (requestedAccount) {
        setAccountId(requestedAccount.id);
      } else if (eligibleAccounts[0]) {
        setAccountId(eligibleAccounts[0].id);
      }
    });
  }, [activeSociety?.id, requestedAccountId]);

  function loadLines(nextAccountId: string, nextPage: number, nextFilters: LineFilters) {
    if (!activeSociety?.id || !nextAccountId) return;
    startTransition(async () => {
      const result = await getUnletteredEntries(activeSociety.id, nextAccountId, {
        page: nextPage,
        pageSize: PAGE_SIZE,
        search: nextFilters.search.trim() || undefined,
        amount: parseAmount(nextFilters.amount),
        dateFrom: nextFilters.dateFrom || undefined,
        dateTo: nextFilters.dateTo || undefined,
        side: nextFilters.side,
      });
      if (result.success && result.data) {
        setLines(result.data.lines);
        setTotal(result.data.total);
        setPage(result.data.page);
      } else {
        toast.error(result.error ?? "Erreur lors du chargement des lignes");
      }
    });
  }

  function load(nextAccountId = accountId) {
    if (!activeSociety?.id || !nextAccountId) return;
    startTransition(async () => {
      const [unletteredResult, letteredResult, suggestionResult] = await Promise.all([
        getUnletteredEntries(activeSociety.id, nextAccountId, {
          page: 1,
          pageSize: PAGE_SIZE,
          search: appliedFilters.search.trim() || undefined,
          amount: parseAmount(appliedFilters.amount),
          dateFrom: appliedFilters.dateFrom || undefined,
          dateTo: appliedFilters.dateTo || undefined,
          side: appliedFilters.side,
        }),
        getLetteredGroups(activeSociety.id, nextAccountId),
        getLetteringSuggestions(activeSociety.id, nextAccountId),
      ]);

      if (unletteredResult.success && unletteredResult.data) {
        setLines(unletteredResult.data.lines);
        setTotal(unletteredResult.data.total);
        setPage(1);
        setSelectedLines([]);
      } else {
        toast.error(unletteredResult.error ?? "Erreur lors du chargement des lignes");
      }

      if (letteredResult.success && letteredResult.data) {
        setLetteredGroups(letteredResult.data.groups);
      } else {
        toast.error(letteredResult.error ?? "Erreur lors du chargement des groupes lettrés");
      }

      if (suggestionResult.success && suggestionResult.data) {
        setSuggestions(suggestionResult.data.suggestions);
        setSuggestionTotal(suggestionResult.data.total);
      } else {
        toast.error(suggestionResult.error ?? "Erreur lors du calcul des suggestions");
      }
    });
  }

  useEffect(() => {
    load(accountId);
    // Chargement uniquement quand le compte sélectionné change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  function toggleLine(line: UnletteredLine) {
    setSelectedLines((current) =>
      current.some((item) => item.id === line.id)
        ? current.filter((item) => item.id !== line.id)
        : [...current, line]
    );
  }

  function togglePage() {
    setSelectedLines((current) => {
      if (pageAllSelected) {
        const pageIds = new Set(lines.map((line) => line.id));
        return current.filter((item) => !pageIds.has(item.id));
      }
      const known = new Set(current.map((item) => item.id));
      return [...current, ...lines.filter((line) => !known.has(line.id))];
    });
  }

  function applyFilters() {
    setAppliedFilters(filters);
    loadLines(accountId, 1, filters);
  }

  function resetFilters() {
    setFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    loadLines(accountId, 1, EMPTY_FILTERS);
  }

  function goToPage(nextPage: number) {
    loadLines(accountId, nextPage, appliedFilters);
  }

  function selectSuggestion(suggestion: LetteringSuggestion) {
    setSelectedLines(
      suggestion.lines.map((line) => ({
        id: line.id,
        debit: line.debit,
        credit: line.credit,
        label: line.label,
        entryDate: line.entryDate,
        piece: line.piece,
        entryLabel: line.entryLabel,
      }))
    );
  }

  function handleLetter() {
    if (!activeSociety?.id) return;
    if (selected.length < 2) {
      toast.error("Sélectionnez au moins deux lignes à lettrer");
      return;
    }

    const hasImbalance = differenceCents !== 0;
    if (hasImbalance && !allowImbalance) {
      toast.error("Cochez « Accepter un écart » pour lettrer un groupe déséquilibré");
      return;
    }
    const trimmedReason = imbalanceReason.trim();
    if (hasImbalance && allowImbalance && trimmedReason.length === 0) {
      toast.error("Un motif est obligatoire pour lettrer avec un écart");
      return;
    }

    startTransition(async () => {
      const result = await letterEntries(activeSociety.id, {
        lineIds: selected,
        allowImbalance: hasImbalance && allowImbalance,
        imbalanceReason: hasImbalance && allowImbalance ? trimmedReason : undefined,
      });
      if (result.success) {
        toast.success(
          hasImbalance
            ? `Lettrage ${result.data?.letteringCode ?? ""} créé avec écart justifié`
            : `Lettrage ${result.data?.letteringCode ?? ""} créé`
        );
        setAllowImbalance(false);
        setImbalanceReason("");
        load(accountId);
      } else {
        toast.error(result.error ?? "Erreur lors du lettrage");
      }
    });
  }

  function handleLetterSuggestion(suggestion: LetteringSuggestion) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const result = await letterEntries(activeSociety.id, { lineIds: suggestion.lineIds });
      if (result.success) {
        toast.success(`Lettrage ${result.data?.letteringCode ?? ""} créé`);
        load(accountId);
      } else {
        toast.error(result.error ?? "Erreur lors du lettrage");
      }
    });
  }

  function handleUnletter(letteringCode: string) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const result = await unletterEntries(activeSociety.id, letteringCode);
      if (result.success) {
        toast.success(`Lettrage ${letteringCode} supprimé`);
        load(accountId);
      } else {
        toast.error(result.error ?? "Erreur lors du délettrage");
      }
    });
  }

  const selected = selectedLines.map((line) => line.id);
  const pageAllSelected = lines.length > 0 && lines.every((line) => selected.includes(line.id));
  // Centimes entiers, sans tolérance : un centime d'écart est un écart (A137).
  const totalDebitCents = selectedLines.reduce((sum, line) => sum + toCents(line.debit), 0);
  const totalCreditCents = selectedLines.reduce((sum, line) => sum + toCents(line.credit), 0);
  const totalDebit = totalDebitCents / 100;
  const totalCredit = totalCreditCents / 100;
  const differenceCents = totalDebitCents - totalCreditCents;
  const difference = Math.abs(differenceCents) / 100;
  const signedDifference = differenceCents / 100;
  const trimmedReason = imbalanceReason.trim();
  const isBalanced = differenceCents === 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstIndex = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastIndex = Math.min(page * PAGE_SIZE, total);
  const canLetter =
    selected.length >= 2 &&
    (isBalanced || (allowImbalance && trimmedReason.length > 0));
  const willLetterWithImbalance = selected.length >= 2 && !isBalanced && allowImbalance && trimmedReason.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link2 className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-semibold">Lettrage</h1>
            <p className="text-sm text-muted-foreground">
              Rapprochement des lignes non lettrées par compte de tiers
            </p>
          </div>
        </div>
        <Button variant="outline" onClick={() => load()} disabled={isPending || !accountId}>
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Actualiser
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Compte à lettrer</CardTitle>
        </CardHeader>
        <CardContent>
          <select
            value={accountId}
            onChange={(event) => {
              // Nouveau compte : filtres remis à zéro avant le chargement.
              setFilters(EMPTY_FILTERS);
              setAppliedFilters(EMPTY_FILTERS);
              setAccountId(event.target.value);
            }}
            className={selectClassName()}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} - {account.label}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Sélection" value={selected.length} />
        <StatCard label="Débit" value={formatCurrency(totalDebit)} />
        <StatCard label="Crédit" value={formatCurrency(totalCredit)} />
        <StatCard
          label="Écart"
          value={formatCurrency(difference)}
          detail={
            <Badge variant={isBalanced ? "success" : "warning"}>
              {isBalanced ? "Équilibré" : "À équilibrer"}
            </Badge>
          }
        />
      </div>

      {selected.length >= 2 && !isBalanced && (
        <Card className="border-warning-border/70 bg-warning-soft/60">
          <CardContent className="space-y-3 pt-6">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={allowImbalance}
                onChange={(event) => setAllowImbalance(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-input accent-warning"
              />
              <span>
                <span className="font-medium">Accepter un écart de {formatCurrency(difference)}</span>
                <br />
                <span className="text-xs text-muted-foreground">
                  Une OD sera créée sur le compte {signedDifference > 0 ? "658000 (perte)" : "758000 (produit)"}{" "}
                  pour solder le groupe. Rôle réservé aux arrondis, écarts de change ou escomptes.
                </span>
              </span>
            </label>
            {allowImbalance && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground" htmlFor="imbalance-reason">
                  Motif de l&apos;écart (obligatoire, 200 car. max.)
                </label>
                <Textarea
                  id="imbalance-reason"
                  value={imbalanceReason}
                  onChange={(event) => setImbalanceReason(event.target.value.slice(0, 200))}
                  placeholder="Ex: Écart de change EUR/USD, escompte accordé, arrondi facture…"
                  className="min-h-16 text-sm"
                />
                <div className="text-right text-xs text-muted-foreground">
                  {trimmedReason.length}/200
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {suggestions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Suggestions de lettrage
              {suggestionTotal > suggestions.length && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  ({suggestions.length} premières sur {suggestionTotal} : lettrez-les pour voir les suivantes)
                </span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Proposition</TableHead>
                    <TableHead className="text-right">Montant</TableHead>
                    <TableHead className="w-44">Période</TableHead>
                    <TableHead className="w-44 text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {suggestions.map((suggestion) => (
                    <TableRow key={suggestion.lineIds.join("-")}>
                      <TableCell>
                        <div className="font-medium">{suggestion.reason}</div>
                        <div className="text-xs text-muted-foreground">
                          {suggestion.lines.map((line) => line.piece ?? line.entryLabel).join(" / ")}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-mono">{formatCurrency(suggestion.totalDebit)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(suggestion.lines[0].entryDate)} - {formatDate(suggestion.lines[suggestion.lines.length - 1].entryDate)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => selectSuggestion(suggestion)}
                            disabled={isPending}
                          >
                            Sélectionner
                          </Button>
                          <Button size="sm" onClick={() => handleLetterSuggestion(suggestion)} disabled={isPending}>
                            <Link2 className="h-4 w-4" />
                            Lettrer
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">Lignes non lettrées</CardTitle>
            <p className="text-xs text-muted-foreground">
              {total === 0
                ? "Aucune ligne"
                : `Lignes ${firstIndex} à ${lastIndex} sur ${total}`}
              {selected.length > 0 && ` — ${selected.length} sélectionnée(s), toutes pages confondues`}
            </p>
          </div>
          <Button
            onClick={handleLetter}
            disabled={isPending || !canLetter}
            variant={willLetterWithImbalance ? "destructive" : "default"}
            title={willLetterWithImbalance ? "Lettrer en acceptant l'écart documenté" : undefined}
          >
            <Link2 className="h-4 w-4" />
            {willLetterWithImbalance ? "Lettrer avec écart" : "Lettrer"}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <form
            className="grid gap-2 border-b p-4 md:grid-cols-6"
            onSubmit={(event) => {
              event.preventDefault();
              applyFilters();
            }}
          >
            <Input
              className="md:col-span-2"
              placeholder="Libellé ou pièce"
              aria-label="Rechercher un libellé ou une pièce"
              value={filters.search}
              onChange={(event) => setFilters({ ...filters, search: event.target.value })}
            />
            <Input
              inputMode="decimal"
              placeholder="Montant exact"
              aria-label="Montant exact"
              value={filters.amount}
              onChange={(event) => setFilters({ ...filters, amount: event.target.value })}
            />
            <Input
              type="date"
              aria-label="Date de début"
              value={filters.dateFrom}
              onChange={(event) => setFilters({ ...filters, dateFrom: event.target.value })}
            />
            <Input
              type="date"
              aria-label="Date de fin"
              value={filters.dateTo}
              onChange={(event) => setFilters({ ...filters, dateTo: event.target.value })}
            />
            <select
              aria-label="Sens"
              className={selectClassName()}
              value={filters.side}
              onChange={(event) => setFilters({ ...filters, side: event.target.value as LineFilters["side"] })}
            >
              <option value="ALL">Débits et crédits</option>
              <option value="DEBIT">Débits</option>
              <option value="CREDIT">Crédits</option>
            </select>
            <div className="flex gap-2 md:col-span-6">
              <Button type="submit" size="sm" variant="outline" disabled={isPending || !accountId}>
                <Search className="h-4 w-4" />
                Rechercher
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={resetFilters} disabled={isPending || !accountId}>
                Effacer les filtres
              </Button>
            </div>
          </form>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">
                    <Checkbox
                      checked={pageAllSelected}
                      onCheckedChange={togglePage}
                      aria-label="Sélectionner toute la page"
                    />
                  </TableHead>
                  <TableHead className="w-24">Date</TableHead>
                  <TableHead className="w-28">Pièce</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead className="text-right">Débit</TableHead>
                  <TableHead className="text-right">Crédit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      Aucune ligne non lettrée pour ce compte
                    </TableCell>
                  </TableRow>
                )}
                {lines.map((line) => (
                  <TableRow key={line.id} data-state={selected.includes(line.id) ? "selected" : undefined}>
                    <TableCell>
                      <Checkbox
                        checked={selected.includes(line.id)}
                        onCheckedChange={() => toggleLine(line)}
                        aria-label="Sélectionner la ligne"
                      />
                    </TableCell>
                    <TableCell className="font-mono text-xs">{formatDate(line.entryDate)}</TableCell>
                    <TableCell className="font-mono text-xs">{line.piece ?? "-"}</TableCell>
                    <TableCell>
                      <div className="text-sm">{line.label ?? line.entryLabel}</div>
                      {line.label && line.label !== line.entryLabel && (
                        <div className="text-xs text-muted-foreground">{line.entryLabel}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono">{line.debit > 0 ? formatCurrency(line.debit) : ""}</TableCell>
                    <TableCell className="text-right font-mono">{line.credit > 0 ? formatCurrency(line.credit) : ""}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {pageCount > 1 && (
            <div className="flex items-center justify-end gap-2 border-t p-3 text-sm">
              <Button
                variant="outline"
                size="sm"
                onClick={() => goToPage(page - 1)}
                disabled={isPending || page <= 1}
                aria-label="Page précédente"
              >
                <ChevronLeft className="h-4 w-4" />
                Précédente
              </Button>
              <span className="tabular-nums text-muted-foreground">
                Page {page} sur {pageCount}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => goToPage(page + 1)}
                disabled={isPending || page >= pageCount}
                aria-label="Page suivante"
              >
                Suivante
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Groupes lettrés</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">Code</TableHead>
                  <TableHead className="w-24">Lignes</TableHead>
                  <TableHead>Pièces</TableHead>
                  <TableHead className="text-right">Débit</TableHead>
                  <TableHead className="text-right">Crédit</TableHead>
                  <TableHead className="w-44">Période</TableHead>
                  <TableHead className="w-28 text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {letteredGroups.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      Aucun groupe lettré pour ce compte
                    </TableCell>
                  </TableRow>
                )}
                {letteredGroups.map((group) => (
                  <TableRow key={group.letteringCode}>
                    <TableCell>
                      <Badge variant="outline" className="font-mono">{group.letteringCode}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm">{group.lineCount}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {group.pieces.length > 0 ? group.pieces.join(", ") : "-"}
                    </TableCell>
                    <TableCell className="text-right font-mono">{formatCurrency(group.totalDebit)}</TableCell>
                    <TableCell className="text-right font-mono">{formatCurrency(group.totalCredit)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {formatDate(group.firstEntryDate)} - {formatDate(group.lastEntryDate)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => handleUnletter(group.letteringCode)} disabled={isPending}>
                        <Unlink2 className="h-4 w-4" />
                        Délettrer
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
