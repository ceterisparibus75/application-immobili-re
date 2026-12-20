"use client";

import { displayName } from "@/lib/user-display-name";
import { useState, useTransition, useEffect, useCallback } from "react";
import Link from "next/link";
import { useSociety } from "@/providers/society-provider";
import {
  getFiscalYears,
  createFiscalYear,
  closeFiscalYear,
  resumeFiscalYearClose,
  generateOpeningEntries,
  getFiscalYearCloseChecklist,
} from "@/actions/accounting";
import type { FiscalYearCloseChecklist, FiscalYearRow } from "@/actions/accounting";
import type { ExistingOpeningEntry } from "@/actions/accounting-fiscal-years";
import { formatDate, formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Lock, Plus, CheckCircle2, AlertTriangle, Archive, FilePlus2, ListChecks, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { checkNumberField, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

/** Détail d'une clôture à reprendre (A296), en français. */
function closeFinalizationDetail(status: NonNullable<FiscalYearRow["closeFinalization"]>): string {
  const parts: string[] = [];
  if (status.unvalidatedEntries > 0) parts.push(`${status.unvalidatedEntries} écriture(s) non validée(s), à faire valider avant la reprise`);
  if (status.unlockedEntries > 0) parts.push(`${status.unlockedEntries} écriture(s) non verrouillée(s)`);
  if (status.unnumberedEntries > 0) parts.push(`${status.unnumberedEntries} écriture(s) sans numéro FEC (FEC provisoire)`);
  if (status.unfrozenLines > 0) parts.push(`${status.unfrozenLines} ligne(s) aux libellés non figés`);
  return `Clôture incomplète : ${parts.join(", ")}. « Reprendre la clôture » termine l'opération sans modifier les montants ni renuméroter les écritures déjà numérotées.`;
}

export default function CloturePage() {
  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id;
  const [isPending, startTransition] = useTransition();
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [closeChecklist, setCloseChecklist] = useState<FiscalYearCloseChecklist | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  // Année saisie en texte (champ effaçable) : contrôlée et convertie à l'envoi.
  const [newYear, setNewYear] = useState({ year: String(new Date().getFullYear()), startDate: "", endDate: "" });
  const [yearError, setYearError] = useState("");
  // Écritures déjà présentes dans le journal des à-nouveaux (refus de génération, décision du 17/12/2026).
  const [openingConflict, setOpeningConflict] = useState<{ entries: ExistingOpeningEntry[] } | null>(null);
  const yearErrorRef = useScrollToError<HTMLParagraphElement>(yearError);

  const reload = useCallback(() => {
    if (!societyId) return;
    getFiscalYears(societyId).then(r => { if (r.success && r.data) setFiscalYears(r.data); });
  }, [societyId]);

  useEffect(() => { reload(); }, [reload]);

  function handleCreate() {
    if (!activeSociety?.id) return;
    const err = checkNumberField({ id: "fiscal-year", label: "Année", value: newYear.year, required: true, integer: true, min: 2000, max: 2100 });
    setYearError(err?.message ?? "");
    if (err) return;
    startTransition(async () => {
      const res = await createFiscalYear(activeSociety.id, { ...newYear, year: numberOr(newYear.year, 0) });
      if (res.success) {
        toast.success("Exercice créé");
        setShowCreate(false);
        reload();
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  function handleClose(fiscalYearId: string, year: number) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const res = await closeFiscalYear(activeSociety.id, fiscalYearId);
      if (res.success) {
        toast.success(`Exercice ${year} clôturé avec succès`);
        reload();
      } else {
        toast.error(res.error ?? "Erreur lors de la clôture");
      }
    });
  }

  // Reprise d'une clôture incomplète (A296) : numérotation FEC et libellés figés.
  function handleResumeClose(fiscalYearId: string, year: number) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const res = await resumeFiscalYearClose(activeSociety.id, fiscalYearId);
      if (res.success) {
        toast.success(`Clôture de l'exercice ${year} terminée : FEC numéroté et libellés figés`);
        reload();
      } else {
        toast.error(res.error ?? "Erreur lors de la reprise de la clôture");
        reload();
      }
    });
  }

  function handleLoadChecklist(fiscalYearId: string) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const res = await getFiscalYearCloseChecklist(activeSociety.id, fiscalYearId);
      if (res.success && res.data) {
        setCloseChecklist(res.data);
      } else {
        toast.error(res.error ?? "Erreur lors du contrôle de clôture");
      }
    });
  }

  function handleGenerateOpeningEntries(fiscalYearId: string) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const res = await generateOpeningEntries(activeSociety.id, fiscalYearId);
      if (res.success) {
        setOpeningConflict(null);
        toast.success(res.data?.alreadyExists ? "Les à-nouveaux existent déjà" : "Écriture d'à-nouveaux créée");
      } else if (res.existingOpeningEntries?.length) {
        setOpeningConflict({ entries: res.existingOpeningEntries });
        toast.error("Le journal des à-nouveaux contient déjà des écritures");
      } else {
        toast.error(res.error ?? "Erreur lors de la génération des à-nouveaux");
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Archive className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-semibold">Exercices et Clôture</h1>
            <p className="text-sm text-muted-foreground">Gestion des exercices comptables et clôture annuelle</p>
          </div>
        </div>
        <Button onClick={() => setShowCreate(s => !s)} variant="outline" size="sm">
          <Plus className="h-4 w-4 mr-1" />Nouvel exercice
        </Button>
      </div>

      {openingConflict && (
        <Card className="border-warning-border bg-warning-soft">
          <CardContent className="flex items-start gap-3 py-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="space-y-1">
              <p className="font-medium">À-nouveaux non générés : le journal des à-nouveaux contient déjà des écritures</p>
              <p className="text-muted-foreground">
                Pour régénérer les à-nouveaux, supprimez les brouillons, puis ramenez à zéro dans le journal « À nouveaux » le solde de chaque compte indiqué dans le message (avec l’expert-comptable), et relancez la génération : elle est acceptée dès que le solde de chaque compte y est nul. Une écriture passée dans un autre journal ne compte pas. Pour garder la reprise existante, ne faites rien : les états annuels la comparent aux soldes de clôture.
              </p>
              <ul className="list-inside list-disc">
                {openingConflict.entries.map((entry) => (
                  <li key={entry.id}>
                    {entry.date} — {entry.piece ? `${entry.piece} — ` : ""}{entry.label}
                    {entry.note ? ` (${entry.note})` : ""}{" "}
                    <Link href={entry.href} className="underline">
                      {entry.draft ? "Ouvrir l’écriture" : "Consulter le grand livre"}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}

      {showCreate && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Créer un exercice</CardTitle>
            <CardDescription>Un exercice doit être créé avant de pouvoir saisir des écritures pour cette période.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-4">
              <div>
                <Label htmlFor="fiscal-year">Année</Label>
                <Input id="fiscal-year" type="text" inputMode="numeric" autoComplete="off" value={newYear.year}
                  aria-invalid={yearError ? true : undefined}
                  aria-describedby={yearError ? "fiscal-year-error" : undefined}
                  onChange={e => setNewYear(s => ({ ...s, year: e.target.value }))} />
                {yearError && (
                  <p id="fiscal-year-error" ref={yearErrorRef} tabIndex={-1} role="alert" className="mt-1 text-xs text-destructive outline-none">{yearError}</p>
                )}
              </div>
              <div>
                <Label>Date de début</Label>
                <Input type="date" value={newYear.startDate}
                  onChange={e => setNewYear(s => ({ ...s, startDate: e.target.value }))} />
              </div>
              <div>
                <Label>Date de fin</Label>
                <Input type="date" value={newYear.endDate}
                  onChange={e => setNewYear(s => ({ ...s, endDate: e.target.value }))} />
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleCreate} disabled={isPending || !newYear.startDate || !newYear.endDate}>
                {isPending ? "Création..." : "Créer l'exercice"}
              </Button>
              <Button variant="outline" onClick={() => setShowCreate(false)}>Annuler</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {closeChecklist && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle className="text-base">Contrôle avant clôture {closeChecklist.year}</CardTitle>
                <CardDescription>
                  {closeChecklist.canClose
                    ? "Tous les contrôles requis sont validés."
                    : "Des points bloquants doivent être corrigés avant clôture."}
                </CardDescription>
              </div>
              <Badge variant={closeChecklist.canClose ? "default" : "destructive"}>
                {closeChecklist.canClose ? "Clôturable" : "Bloqué"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-3">
            {closeChecklist.checks.map((check) => (
              <div key={check.key} className="rounded-md border p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                  {check.status === "PASS" ? (
                    <CheckCircle2 className="h-4 w-4 text-success" />
                  ) : check.status === "WARNING" ? (
                    <AlertTriangle className="h-4 w-4 text-warning" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-destructive" />
                  )}
                  {check.label}
                </div>
                <p className="text-xs text-muted-foreground">{check.detail}</p>
                {check.links && check.links.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    {check.links.map((link) => (
                      <li key={link.href}>
                        <Link href={link.href} className="text-primary underline-offset-2 hover:underline">{link.label}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Liste des exercices</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Année</TableHead>
                <TableHead>Début</TableHead>
                <TableHead>Fin</TableHead>
                <TableHead>Statut</TableHead>
                <TableHead>Clôturé par</TableHead>
                <TableHead>Date clôture</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {fiscalYears.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Aucun exercice créé</TableCell>
                </TableRow>
              )}
              {fiscalYears.map(fy => (
                <TableRow key={fy.id}>
                  <TableCell className="font-bold text-base">{fy.year}</TableCell>
                  <TableCell>{formatDate(fy.startDate)}</TableCell>
                  <TableCell>{formatDate(fy.endDate)}</TableCell>
                  <TableCell>
                    {fy.isClosed
                      ? <Badge variant="outline" className="gap-1"><Lock className="h-3 w-3" />Clôturé</Badge>
                      : <Badge variant="default" className="gap-1"><CheckCircle2 className="h-3 w-3" />En cours</Badge>
                    }
                    {fy.closeFinalization?.pending && (
                      <Badge variant="destructive" className="ml-1 gap-1" title={closeFinalizationDetail(fy.closeFinalization)}>
                        <AlertTriangle className="h-3 w-3" />Clôture à reprendre
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {fy.closedBy ? displayName(fy.closedBy) : "—"}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {fy.closedAt ? formatDateTime(fy.closedAt) : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    {fy.isClosed ? (
                      <div className="flex justify-end gap-2">
                        {fy.closeFinalization?.pending && (
                          <Button variant="destructive" size="sm" disabled={isPending} onClick={() => handleResumeClose(fy.id, fy.year)}
                            title={closeFinalizationDetail(fy.closeFinalization)}>
                            <RotateCcw className="h-3 w-3 mr-1" />Reprendre la clôture
                          </Button>
                        )}
                        <Button variant="outline" size="sm" disabled={isPending} onClick={() => handleGenerateOpeningEntries(fy.id)}>
                          <FilePlus2 className="h-3 w-3 mr-1" />À-nouveaux
                        </Button>
                      </div>
                    ) : (
                      <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={isPending} onClick={() => handleLoadChecklist(fy.id)}>
                          <ListChecks className="h-3 w-3 mr-1" />Contrôles
                        </Button>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="destructive" size="sm" disabled={isPending}>
                              <Lock className="h-3 w-3 mr-1" />Clôturer
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle className="flex items-center gap-2">
                                <AlertTriangle className="h-5 w-5 text-destructive" />
                                Clôturer l&apos;exercice {fy.year}&nbsp;?
                              </AlertDialogTitle>
                              <AlertDialogDescription className="space-y-2">
                                <p>Cette opération est <strong>irréversible</strong>. Elle va&nbsp;:</p>
                                <ul className="list-disc pl-4 space-y-1">
                                  <li>Verrouiller toutes les écritures de l&apos;exercice {fy.year}</li>
                                  <li>Interdire toute nouvelle écriture sur cet exercice</li>
                                  <li>Vérifier l&apos;équilibre global (débit = crédit) et celui de chaque écriture, au centime</li>
                                  <li>Numéroter définitivement les écritures du FEC et figer leurs libellés</li>
                                  <li>Bloquer la clôture si des comptes mouvementés ne sont pas revus</li>
                                </ul>
                                <p className="font-medium text-destructive">Toutes les écritures doivent être validées avant la clôture.</p>
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Annuler</AlertDialogCancel>
                              <AlertDialogAction onClick={() => handleClose(fy.id, fy.year)} className="bg-destructive hover:bg-destructive/90">
                                Confirmer la clôture
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Info RGPD */}
      <Card className="border-muted bg-muted/20">
        <CardContent className="py-4 flex items-start gap-3">
          <AlertTriangle className="h-4 w-4 text-warning mt-0.5 flex-shrink-0" />
          <div className="text-xs text-muted-foreground">
            <strong>Durée de conservation&nbsp;:</strong> Les données comptables doivent être conservées pendant 10 ans (obligation légale, article L123-22 du Code de commerce). La clôture d&apos;un exercice ne supprime pas les données.
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
