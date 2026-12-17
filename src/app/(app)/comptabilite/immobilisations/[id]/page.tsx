import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Archive } from "lucide-react";
import { getFullSession } from "@/lib/auth-session";
import { prisma } from "@/lib/prisma";
import { requireSocietyAccess } from "@/lib/permissions";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  depreciationPeriodLabel,
  isServiceStartBeforeAcquisition,
  REAL_ESTATE_FIXED_ASSET_PRESETS,
  SERVICE_START_BEFORE_ACQUISITION_EXPLANATION,
} from "@/lib/fixed-assets";
import { isFixedAssetExited } from "@/lib/fixed-asset-depreciation";
import { FIXED_ASSET_DISPOSAL_REASON_LABELS } from "@/lib/fixed-asset-disposal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EntryStatusBadge, FixedAssetStatusBadge, StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FixedAssetDisposalForm, CancelDisposalButton } from "../_components/fixed-asset-disposal-form";

export const metadata = { title: "Fiche de l'immobilisation" };

const LINE_STATUS: Record<string, { label: string; tone: "info" | "success" | "neutral" }> = {
  PLANNED: { label: "À comptabiliser", tone: "info" },
  POSTED: { label: "Comptabilisée", tone: "success" },
  SKIPPED: { label: "Sans objet (sortie)", tone: "neutral" },
};

function toInputDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export default async function FixedAssetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const h = await headers();
  const societyId = h.get("x-society-id");
  const session = await getFullSession();
  if (!societyId || !session?.user?.id) return null;

  try {
    await requireSocietyAccess(session.user.id, societyId, "COMPTABLE");
  } catch {
    return null;
  }

  const asset = await prisma.fixedAsset.findFirst({
    where: { id, societyId },
    include: {
      building: { select: { name: true } },
      assetAccount: { select: { code: true, label: true } },
      depreciationAccount: { select: { code: true, label: true } },
      expenseAccount: { select: { code: true, label: true } },
      depreciationLines: {
        orderBy: { fiscalYear: "asc" },
        include: { journalEntry: { select: { piece: true, status: true } } },
      },
      disposalDepreciationEntry: { select: { piece: true, status: true } },
      disposalEntry: { select: { piece: true, status: true } },
      disposalSaleEntry: { select: { piece: true, status: true } },
    },
  });
  if (!asset) notFound();

  const exited = isFixedAssetExited(asset.status);
  // Plan enregistré avant le contrôle de chronologie (relecture R13 de l'audit
  // A554) : génération et sortie refusées par le serveur, donc ni bouton ni
  // formulaire ; la fiche explique la régularisation.
  const invertedPlan = !exited && isServiceStartBeforeAcquisition(asset);
  const preset = REAL_ESTATE_FIXED_ASSET_PRESETS[asset.category];
  const disposalEntries = [
    { title: "Dotation jusqu'à la sortie", entry: asset.disposalDepreciationEntry },
    { title: "Sortie de l'actif", entry: asset.disposalEntry },
    { title: "Produit de cession", entry: asset.disposalSaleEntry },
  ].filter((item) => item.entry);
  const cancellable = disposalEntries.every((item) => item.entry?.status === "BROUILLON");

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex items-center gap-3">
        <Button aria-label="Retour au registre" variant="ghost" size="icon" asChild>
          <Link href="/comptabilite/immobilisations">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <Archive className="h-6 w-6 text-primary" />
        <div>
          <h1 className="text-2xl font-semibold">{asset.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge variant="outline">{preset?.label ?? asset.category}</Badge>
            <FixedAssetStatusBadge status={asset.status} />
          </div>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Caractéristiques</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm md:grid-cols-3">
          <div><div className="text-muted-foreground">Immeuble</div>{asset.building.name}</div>
          <div><div className="text-muted-foreground">Date d&apos;acquisition</div>{formatDate(asset.acquisitionDate)}</div>
          <div><div className="text-muted-foreground">Mise en service</div>{formatDate(asset.serviceStartDate)}</div>
          <div><div className="text-muted-foreground">Base amortissable</div><span className="font-mono">{formatCurrency(asset.depreciableBase)}</span></div>
          <div><div className="text-muted-foreground">Valeur résiduelle</div><span className="font-mono">{formatCurrency(asset.residualValue)}</span></div>
          <div><div className="text-muted-foreground">Durée</div>{asset.durationMonths} mois</div>
          <div className="md:col-span-3">
            <div className="text-muted-foreground">Comptes</div>
            <span className="font-mono text-xs">
              {asset.assetAccount.code} {asset.assetAccount.label} · {asset.depreciationAccount.code} · {asset.expenseAccount.code}
            </span>
          </div>
        </CardContent>
      </Card>

      {invertedPlan && (
        <Card role="alert" className="border-warning-border bg-warning-soft">
          <CardHeader>
            <CardTitle className="text-base">À régulariser : mise en service antérieure à l&apos;acquisition</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              La date de mise en service ({formatDate(asset.serviceStartDate)}) précède la date d&apos;acquisition
              ({formatDate(asset.acquisitionDate)}) : ce plan ferait porter des dotations sur une période où le bien
              n&apos;était pas acquis. L&apos;application ne génère donc ni dotation ni sortie pour cette immobilisation.
            </p>
            <p>{SERVICE_START_BEFORE_ACQUISITION_EXPLANATION}</p>
            <p>
              Les dates d&apos;une immobilisation enregistrée ne se modifient pas dans l&apos;application. À faire avec
              l&apos;expert-comptable : vérifiez les deux dates sur la facture et le procès-verbal de réception, puis saisissez au journal, en opérations diverses (681 / 28), la dotation réellement due —
              aucune avant le mois d&apos;acquisition. Les dotations de ce plan restent « à comptabiliser » dans le
              tableau ci-dessous et ne bloquent pas la clôture : elle les signale comme « à régulariser ».
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Plan d&apos;amortissement</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Année</TableHead>
                  <TableHead>Période</TableHead>
                  <TableHead className="text-right">Dotation</TableHead>
                  <TableHead className="text-right">Cumul</TableHead>
                  <TableHead className="text-right">Valeur nette</TableHead>
                  <TableHead>État</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {asset.depreciationLines.map((line) => {
                  const status = LINE_STATUS[line.status] ?? LINE_STATUS.PLANNED;
                  return (
                    <TableRow key={line.id}>
                      <TableCell>{line.fiscalYear}</TableCell>
                      <TableCell className="text-sm">{depreciationPeriodLabel(line)}</TableCell>
                      <TableCell className="text-right font-mono">{formatCurrency(line.amount)}</TableCell>
                      <TableCell className="text-right font-mono">{formatCurrency(line.accumulatedAmount)}</TableCell>
                      <TableCell className="text-right font-mono">{formatCurrency(line.netBookValue)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                          {line.journalEntry?.piece && (
                            <span className="text-xs text-muted-foreground">{line.journalEntry.piece}</span>
                          )}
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

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sortie du patrimoine</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {asset.disposalDate ? (
            <>
              <div className="grid gap-3 md:grid-cols-3">
                <div><div className="text-muted-foreground">Date de sortie</div>{formatDate(asset.disposalDate)}</div>
                <div>
                  <div className="text-muted-foreground">Motif</div>
                  {asset.disposalReason ? FIXED_ASSET_DISPOSAL_REASON_LABELS[asset.disposalReason] : "—"}
                </div>
                <div>
                  <div className="text-muted-foreground">Prix de cession</div>
                  <span className="font-mono">{asset.disposalPrice != null ? formatCurrency(asset.disposalPrice) : "Sans prix"}</span>
                </div>
                {asset.disposalComment && (
                  <div className="md:col-span-3"><div className="text-muted-foreground">Commentaire</div>{asset.disposalComment}</div>
                )}
              </div>
              <div>
                <div className="mb-2 text-muted-foreground">Écritures générées</div>
                <ul className="space-y-1">
                  {disposalEntries.map((item) => (
                    <li key={item.title} className="flex flex-wrap items-center gap-2">
                      <span>{item.title}</span>
                      <span className="font-mono text-xs text-muted-foreground">{item.entry?.piece}</span>
                      {item.entry && <EntryStatusBadge status={item.entry.status} />}
                    </li>
                  ))}
                </ul>
              </div>
              {cancellable ? (
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                  <p className="text-muted-foreground">
                    Les écritures de la sortie sont en brouillon : la sortie peut encore être annulée (écritures supprimées,
                    plan d&apos;amortissement rétabli).
                  </p>
                  <CancelDisposalButton societyId={societyId} fixedAssetId={asset.id} />
                </div>
              ) : (
                <p className="text-muted-foreground">
                  Une écriture de la sortie est validée : la sortie est définitive. Une erreur se corrige par une écriture
                  de régularisation, avec l&apos;expert-comptable.
                </p>
              )}
            </>
          ) : exited ? (
            <p className="text-muted-foreground">
              Cette immobilisation a été sortie du patrimoine avant le parcours de sortie de l&apos;application : la
              dotation jusqu&apos;à la date de sortie et les écritures de sortie se régularisent avec l&apos;expert-comptable.
            </p>
          ) : invertedPlan ? (
            <p className="text-muted-foreground">
              La sortie ne peut pas être enregistrée par l&apos;application tant que la date de mise en service précède
              la date d&apos;acquisition : régularisez-la avec l&apos;expert-comptable (voir l&apos;encadré ci-dessus).
            </p>
          ) : (
            <FixedAssetDisposalForm
              societyId={societyId}
              asset={{
                id: asset.id,
                name: asset.name,
                depreciableBase: asset.depreciableBase,
                residualValue: asset.residualValue,
                durationMonths: asset.durationMonths,
                serviceStartDate: toInputDate(asset.serviceStartDate),
                acquisitionDate: toInputDate(asset.acquisitionDate),
              }}
              lines={asset.depreciationLines.map((line) => ({
                id: line.id,
                fiscalYear: line.fiscalYear,
                amount: line.amount,
                status: line.status,
                journalEntryId: line.journalEntryId,
                entryValidated: line.journalEntry ? line.journalEntry.status !== "BROUILLON" : undefined,
              }))}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
