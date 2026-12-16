"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Download, FileSpreadsheet, Info, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import { getAnnualStatements, type AnnualStatementLine, type AnnualStatements } from "@/actions/annual-statements";
import { getFiscalYears, type FiscalYearRow } from "@/actions/accounting";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useSociety } from "@/providers/society-provider";
import { formatCurrency, formatDate } from "@/lib/utils";
import { annualStatementsCsvFilename, annualStatementsToCsv } from "@/lib/annual-statements-export";

function selectClassName() {
  return "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";
}

function StatementTable({
  title,
  lines,
  total,
}: {
  title: string;
  lines: AnnualStatementLine[];
  total: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-28">Compte</TableHead>
              <TableHead>Intitulé</TableHead>
              <TableHead className="text-right">Montant</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.length === 0 && (
              <TableRow>
                <TableCell colSpan={3} className="py-8 text-center text-muted-foreground">
                  Aucun mouvement
                </TableCell>
              </TableRow>
            )}
            {lines.map((line) => (
              <TableRow key={`${line.accountId}-${line.code}`}>
                <TableCell className="font-mono text-sm font-medium">{line.code}</TableCell>
                <TableCell>
                  {line.label}
                  {line.collectiveAccountCode && (
                    <span className="block text-xs text-muted-foreground">Collectif {line.collectiveAccountCode}</span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(line.amount)}</TableCell>
              </TableRow>
            ))}
            <TableRow className="bg-muted/30 font-semibold">
              <TableCell colSpan={2}>Total</TableCell>
              <TableCell className="text-right font-mono">{formatCurrency(total)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// Actif en brut / amortissements et dépréciations / net (A389, audit du
// 16/12/2026) : les comptes 28, 29, 39, 49 et 59 viennent en déduction de
// l'actif brut, jamais au passif.
function AssetTable({ data }: { data: AnnualStatements }) {
  const { assets, totalAssets, totalGrossAssets, totalDepreciation } = data.balanceSheet;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Actif</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-28">Compte</TableHead>
              <TableHead>Intitulé</TableHead>
              <TableHead className="text-right">Brut</TableHead>
              <TableHead className="text-right">Amort. et dépréc.</TableHead>
              <TableHead className="text-right">Net</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {assets.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  Aucun mouvement
                </TableCell>
              </TableRow>
            )}
            {assets.map((line) => (
              <TableRow key={`${line.accountId}-${line.code}`}>
                <TableCell className="font-mono text-sm font-medium">{line.code}</TableCell>
                <TableCell>
                  {line.label}
                  {line.depreciationAccounts && line.depreciationAccounts.length > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      Déduit : {line.depreciationAccounts.join(", ")}
                    </span>
                  )}
                  {line.collectiveAccountCode && (
                    <span className="block text-xs text-muted-foreground">Collectif {line.collectiveAccountCode}</span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(line.gross ?? line.amount)}</TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(line.depreciation ?? 0)}</TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(line.amount)}</TableCell>
              </TableRow>
            ))}
            <TableRow className="bg-muted/30 font-semibold">
              <TableCell colSpan={2}>Total</TableCell>
              <TableCell className="text-right font-mono">{formatCurrency(totalGrossAssets)}</TableCell>
              <TableCell className="text-right font-mono">{formatCurrency(totalDepreciation)}</TableCell>
              <TableCell className="text-right font-mono">{formatCurrency(totalAssets)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export default function AnnualStatementsPage() {
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [fiscalYearId, setFiscalYearId] = useState("");
  const [data, setData] = useState<AnnualStatements | null>(null);
  // Dernière demande lancée : une réponse plus ancienne (exercice ou société
  // quittés entre-temps) est ignorée (A391, audit du 16/12/2026).
  const requestRef = useRef(0);
  const societyId = activeSociety?.id;
  const [shownSocietyId, setShownSocietyId] = useState(societyId);
  if (shownSocietyId !== societyId) {
    // Changement de société : l'exercice et le bilan affichés sont invalidés.
    setShownSocietyId(societyId);
    setData(null);
    setFiscalYears([]);
    setFiscalYearId("");
  }

  useEffect(() => {
    requestRef.current += 1;
    if (!societyId) return;
    let cancelled = false;
    getFiscalYears(societyId).then((result) => {
      if (cancelled || !result.success || !result.data) return;
      setFiscalYears(result.data);
      const selected = result.data.find((year) => !year.isClosed) ?? result.data[0];
      if (selected) setFiscalYearId(selected.id);
    });
    return () => {
      cancelled = true;
    };
  }, [societyId]);

  function load(nextFiscalYearId = fiscalYearId) {
    if (!societyId || !nextFiscalYearId) return;
    const requestId = ++requestRef.current;
    startTransition(async () => {
      const result = await getAnnualStatements(societyId, nextFiscalYearId);
      if (requestId !== requestRef.current) return;
      if (result.success && result.data) {
        setData(result.data);
      } else {
        // Échec : rien n'est affiché ni exportable plutôt que le bilan d'un
        // autre exercice (A391).
        setData(null);
        toast.error(result.error ?? "Erreur lors du calcul des états annuels");
      }
    });
  }

  // Export possible seulement pour l'exercice sélectionné et effectivement chargé.
  const exportable = data !== null && data.fiscalYear.id === fiscalYearId && !isPending;

  function handleExportCsv() {
    if (!data || !exportable) return;
    const blob = new Blob([annualStatementsToCsv(data)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = annualStatementsCsvFilename(data);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  useEffect(() => {
    load(fiscalYearId);
    // Chargement uniquement quand l'exercice change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscalYearId]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <FileSpreadsheet className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-semibold">Bilan de gestion</h1>
            <p className="text-sm text-muted-foreground">
              Résultat simplifié et situation patrimoniale par exercice
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={fiscalYearId}
            onChange={(event) => {
              setData(null);
              setFiscalYearId(event.target.value);
            }}
            className={selectClassName() + " w-40"}
          >
            {fiscalYears.map((year) => (
              <option key={year.id} value={year.id}>
                {year.year}
              </option>
            ))}
          </select>
          <Button variant="outline" onClick={() => load()} disabled={isPending || !fiscalYearId}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Actualiser
          </Button>
          <Button variant="outline" onClick={handleExportCsv} disabled={!exportable}>
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
        </div>
      </div>

      {data && (
        <>
          <Card className="border-muted bg-muted/20">
            <CardContent className="flex items-start gap-3 py-3 text-sm text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p>
                  Exercice {data.fiscalYear.year} : {formatDate(data.fiscalYear.startDate)} au {formatDate(data.fiscalYear.endDate)}
                </p>
                <p>
                  Document de pilotage interne hors liasse fiscale. À utiliser pour préparer le dossier annuel ou l’export expert-comptable.
                </p>
              </div>
            </CardContent>
          </Card>

          {data.balanceSheet.abnormalContraAccounts.length > 0 && (
            <Card className="border-warning-border bg-warning-soft">
              <CardContent className="flex items-start gap-3 py-3 text-sm">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="space-y-1">
                  <p className="font-medium">Amortissement ou dépréciation au solde débiteur</p>
                  <p className="text-muted-foreground">
                    Ces comptes correcteurs devraient être créditeurs : la valeur nette dépasse la valeur brute. Vérifiez les écritures (reprise excessive, sens inversé).
                  </p>
                  <ul className="list-inside list-disc">
                    {data.balanceSheet.abnormalContraAccounts.map((account) => (
                      <li key={account.accountId}>
                        <span className="font-mono">{account.code}</span> {account.label} : {formatCurrency(account.debitBalance)} au débit
                      </li>
                    ))}
                  </ul>
                </div>
              </CardContent>
            </Card>
          )}

          {data.balanceSheet.openingCheck?.status === "ECARTS" && (
            <Card className="border-warning-border bg-warning-soft">
              <CardContent className="flex items-start gap-3 py-3 text-sm">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="space-y-1">
                  <p className="font-medium">
                    Les à-nouveaux ne reprennent pas exactement les soldes de clôture {data.balanceSheet.openingCheck.previousYear}
                  </p>
                  <p className="text-muted-foreground">
                    Rapprochement compte par compte entre la clôture de l’exercice précédent et le journal des à-nouveaux (AN). Un compte omis ou repris deux fois peut laisser le bilan équilibré : vérifiez le journal AN.
                  </p>
                  <ul className="list-inside list-disc">
                    {data.balanceSheet.openingCheck.discrepancies.map((discrepancy) => (
                      <li key={discrepancy.code}>
                        <span className="font-mono">{discrepancy.code}</span> {discrepancy.label} : à-nouveau{" "}
                        {formatCurrency(discrepancy.actual)}, solde de clôture {formatCurrency(discrepancy.expected)} (débit − crédit)
                      </li>
                    ))}
                  </ul>
                </div>
              </CardContent>
            </Card>
          )}

          {data.balanceSheet.unclassified.length > 0 && (
            <Card className="border-warning-border bg-warning-soft">
              <CardContent className="flex items-start gap-3 py-3 text-sm">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div className="space-y-1">
                  <p className="font-medium">
                    {data.balanceSheet.unclassified.length === 1
                      ? "1 compte n’est rattaché à aucune classe du plan comptable"
                      : `${data.balanceSheet.unclassified.length} comptes ne sont rattachés à aucune classe du plan comptable`}
                  </p>
                  <p className="text-muted-foreground">
                    Comptes auxiliaires sans compte collectif : ils sont présentés à l’actif ou au passif selon le sens de leur solde. Rattachez-les à leur compte collectif dans le{" "}
                    <Link href="/comptabilite/plan-comptable" className="underline">
                      plan comptable
                    </Link>{" "}
                    (bouton « Compte collectif »).
                  </p>
                  <ul className="list-inside list-disc">
                    {data.balanceSheet.unclassified.map((account) => (
                      <li key={account.accountId}>
                        <span className="font-mono">{account.code}</span> {account.label} : {formatCurrency(Math.abs(account.balance))} au{" "}
                        {account.side === "ACTIF" ? "débit (actif)" : "crédit (passif)"}
                      </li>
                    ))}
                  </ul>
                </div>
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 md:grid-cols-4">
            <StatCard label="Produits" value={formatCurrency(data.incomeStatement.totalProducts)} />
            <StatCard label="Charges" value={formatCurrency(data.incomeStatement.totalCharges)} />
            <StatCard label="Résultat" value={formatCurrency(data.incomeStatement.result)} />
            <StatCard
              label="Bilan"
              value={formatCurrency(data.balanceSheet.totalAssets)}
              detail={
                <Badge variant={data.balanceSheet.balanced ? "success" : "danger"} className="gap-1">
                  {!data.balanceSheet.balanced && <TriangleAlert className="h-3 w-3" />}
                  {data.balanceSheet.balanced ? "Équilibré" : `Écart ${formatCurrency(data.balanceSheet.gap)}`}
                </Badge>
              }
            />
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            <AssetTable data={data} />
            <StatementTable title="Passif" lines={data.balanceSheet.liabilities} total={data.balanceSheet.totalLiabilities} />
            <StatementTable title="Charges" lines={data.incomeStatement.charges} total={data.incomeStatement.totalCharges} />
            <StatementTable title="Produits" lines={data.incomeStatement.products} total={data.incomeStatement.totalProducts} />
          </div>
        </>
      )}
    </div>
  );
}
