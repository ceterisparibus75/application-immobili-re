"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { DoorOpen, Loader2, Trash2, AlertTriangle, CalendarClock, Wallet } from "lucide-react";
import {
  addDepositRetention,
  deleteDepositMovement,
  recordDepositRefund,
  recordLeaseExit,
  recordLeaseNotice,
  type LeaseExitSummary,
} from "@/actions/lease-exit";
import {
  canReduceNotice,
  computeDepositRefundDueDate,
  computeNotice,
  LEASE_EXIT_HASH,
  REDUCED_NOTICE_REASONS,
  type NoticeGivenBy,
  type ReducedNoticeReason,
} from "@/lib/lease-exit";
import { checkNumberField, numberOr, type NumberFieldError } from "@/lib/number-input";
import { buildExitInvoiceLines, type ExitBillingFrequency } from "@/lib/lease-exit-prorata";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";

const MOVEMENT_LABELS: Record<string, string> = {
  ENCAISSEMENT: "Encaissement",
  RETENUE: "Retenue",
  RESTITUTION_PARTIELLE: "Restitution partielle",
  RESTITUTION_TOTALE: "Restitution",
};

function eur(value: number): string {
  return value.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

function fmtDate(value: Date | string | null | undefined): string {
  return value ? new Date(value).toLocaleDateString("fr-FR", { timeZone: "UTC" }) : "—";
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function isoDay(value: Date | string | null | undefined): string {
  return value ? new Date(value).toISOString().slice(0, 10) : todayIso();
}

interface LeaseExitPanelProps {
  societyId: string;
  leaseId: string;
  leaseType: string;
  leaseStartDate: string;
  /** Fin de la période en cours (après reconduction) ; null = durée indéterminée. */
  currentTermEnd: string | null;
  paymentFrequency: ExitBillingFrequency;
  periodRentHT: number;
  summary: LeaseExitSummary;
}

export function LeaseExitPanel({
  societyId,
  leaseId,
  leaseType,
  leaseStartDate,
  currentTermEnd,
  paymentFrequency,
  periodRentHT,
  summary,
}: LeaseExitPanelProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const terminated = summary.status === "RESILIE";

  // ── Congé ────────────────────────────────────────────────────────────────
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [givenBy, setGivenBy] = useState<NoticeGivenBy>("LOCATAIRE");
  const [noticeDate, setNoticeDate] = useState(todayIso());
  const [reducedNotice, setReducedNotice] = useState(false);
  const [reducedReason, setReducedReason] = useState<ReducedNoticeReason>("ZONE_TENDUE");
  const [comment, setComment] = useState("");
  const reducible = canReduceNotice(leaseType, givenBy);
  const noticePreview = useMemo(
    () =>
      noticeDate
        ? computeNotice({
            leaseType,
            givenBy,
            noticeDate: new Date(noticeDate),
            reducedNotice: reducible && reducedNotice,
            leaseStartDate: new Date(leaseStartDate),
            currentTermEnd: currentTermEnd ? new Date(currentTermEnd) : null,
          })
        : null,
    [leaseType, givenBy, noticeDate, reducible, reducedNotice, leaseStartDate, currentTermEnd],
  );

  // ── Sortie ───────────────────────────────────────────────────────────────
  const [exitOpen, setExitOpen] = useState(false);
  const [exitDate, setExitDate] = useState(isoDay(summary.notice?.dueDate ?? null));
  const [inventoryConforms, setInventoryConforms] = useState(true);
  const [createFinalInvoice, setCreateFinalInvoice] = useState(true);

  // « Résilier le bail » (carte Situation actuelle, lien #resilier) ouvre la
  // sortie du locataire : aucune résiliation sans prorata ni dépôt de garantie.
  useEffect(() => {
    if (terminated) return;
    function openFromHash() {
      if (window.location.hash !== `#${LEASE_EXIT_HASH}`) return;
      setExitOpen(true);
      document.getElementById("sortie-du-locataire")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [terminated]);

  function onExitOpenChange(open: boolean) {
    setExitOpen(open);
    // Retire l'ancre pour qu'un nouveau clic sur « Résilier le bail » rouvre la fenêtre.
    if (!open && window.location.hash === `#${LEASE_EXIT_HASH}`) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }
  const exitPreview = useMemo(() => {
    if (!exitDate) return null;
    const date = new Date(exitDate);
    if (Number.isNaN(date.getTime())) return null;
    return {
      prorata: buildExitInvoiceLines({
        exitDate: date,
        frequency: paymentFrequency,
        periodRentHT,
        rentVatRate: 0,
        monthlyCharges: [],
        lotLabel: "",
      }),
      depositDue: computeDepositRefundDueDate(date, inventoryConforms),
    };
  }, [exitDate, inventoryConforms, paymentFrequency, periodRentHT]);

  // ── Dépôt ────────────────────────────────────────────────────────────────
  const [retentionReason, setRetentionReason] = useState("");
  const [retentionAmount, setRetentionAmount] = useState("");
  const [refundAmount, setRefundAmount] = useState(
    summary.statement.remainingToRefund ? summary.statement.remainingToRefund.toFixed(2).replace(".", ",") : "",
  );
  // Montants saisis en texte (virgule acceptée) : erreur affichée sous le champ fautif.
  const [amountError, setAmountError] = useState<NumberFieldError | null>(null);

  /** Contrôle un montant à l'envoi ; renvoie le nombre, ou null après avoir affiché l'erreur. */
  function checkedAmount(id: string, label: string, value: string): number | null {
    const err = checkNumberField({ id, label, value, required: true, min: 0 });
    setAmountError(err);
    if (err) {
      document.getElementById(id)?.focus();
      return null;
    }
    return numberOr(value, 0);
  }
  const [refundDate, setRefundDate] = useState(todayIso());

  function run<T>(action: () => Promise<{ success: boolean; error?: string; data?: T }>, ok: string, after?: (data?: T) => void) {
    startTransition(async () => {
      const result = await action();
      if (!result.success) {
        toast.error(result.error ?? "Erreur");
        return;
      }
      toast.success(ok);
      after?.(result.data);
      router.refresh();
    });
  }

  const s = summary.statement;

  return (
    <Card id="sortie-du-locataire" className="scroll-mt-24">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <DoorOpen className="h-4 w-4" />
          Sortie du locataire
        </CardTitle>
        <CardDescription>Congé, sortie effective, dépôt de garantie et solde de tout compte.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {summary.notice && (
          <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1">
            <p className="text-sm font-medium">{summary.notice.title}</p>
            <p className="text-muted-foreground">
              Reçu le {fmtDate(summary.notice.eventDate)}
              {summary.notice.dueDate ? ` · sortie prévue le ${fmtDate(summary.notice.dueDate)}` : ""}
            </p>
            {summary.notice.description && (
              <p className="whitespace-pre-line text-muted-foreground">{summary.notice.description}</p>
            )}
          </div>
        )}

        {!terminated && (
          <div className="flex flex-col gap-2">
            <Dialog open={noticeOpen} onOpenChange={setNoticeOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="w-full">
                  <CalendarClock className="h-4 w-4" />
                  Enregistrer un congé
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Congé (préavis)</DialogTitle>
                  <DialogDescription>
                    Le préavis court à compter de la réception du congé (lettre recommandée, acte de commissaire de justice
                    ou remise en main propre).
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="notice-given-by">Congé donné par</Label>
                      <NativeSelect
                        id="notice-given-by"
                        value={givenBy}
                        options={[
                          { value: "LOCATAIRE", label: "Le locataire" },
                          { value: "BAILLEUR", label: "Le bailleur" },
                        ]}
                        onChange={(e) => setGivenBy(e.target.value as NoticeGivenBy)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="notice-date">Date de réception</Label>
                      <Input id="notice-date" type="date" value={noticeDate} onChange={(e) => setNoticeDate(e.target.value)} />
                    </div>
                  </div>
                  {reducible && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <input
                          id="notice-reduced"
                          type="checkbox"
                          className="h-4 w-4"
                          checked={reducedNotice}
                          onChange={(e) => setReducedNotice(e.target.checked)}
                        />
                        <Label htmlFor="notice-reduced">Préavis réduit à un mois</Label>
                      </div>
                      {reducedNotice && (
                        <NativeSelect
                          aria-label="Motif du préavis réduit"
                          value={reducedReason}
                          options={Object.entries(REDUCED_NOTICE_REASONS).map(([value, label]) => ({ value, label }))}
                          onChange={(e) => setReducedReason(e.target.value as ReducedNoticeReason)}
                        />
                      )}
                    </div>
                  )}
                  {noticePreview && (
                    <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1">
                      {noticePreview.rule.months === null ? (
                        <p className="text-destructive">{noticePreview.rule.note}</p>
                      ) : (
                        <>
                          <p>
                            Préavis : <strong>{noticePreview.rule.months} mois</strong> ({noticePreview.rule.basis})
                          </p>
                          <p>
                            Sortie au plus tôt le <strong>{fmtDate(noticePreview.exitDate)}</strong>
                          </p>
                          {noticePreview.rule.note && <p className="text-xs text-muted-foreground">{noticePreview.rule.note}</p>}
                        </>
                      )}
                      {noticePreview.warnings.map((w) => (
                        <p key={w} className="text-xs text-warning flex gap-1">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          {w}
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label htmlFor="notice-comment">Note interne</Label>
                    <Textarea id="notice-comment" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setNoticeOpen(false)}>
                    Annuler
                  </Button>
                  <Button
                    disabled={isPending || !noticeDate || noticePreview?.rule.months === null}
                    onClick={() =>
                      run(
                        () =>
                          recordLeaseNotice(societyId, {
                            leaseId,
                            givenBy,
                            noticeDate,
                            reducedNotice: reducible && reducedNotice,
                            reducedReason: reducible && reducedNotice ? reducedReason : null,
                            comment: comment || null,
                          }),
                        "Congé enregistré",
                        (data) => {
                          setNoticeOpen(false);
                          if (data && "exitDate" in (data as object)) {
                            const exit = (data as { exitDate: string | null }).exitDate;
                            if (exit) setExitDate(exit.slice(0, 10));
                          }
                        },
                      )
                    }
                  >
                    {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                    Enregistrer le congé
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={exitOpen} onOpenChange={onExitOpenChange}>
              <DialogTrigger asChild>
                <Button variant="destructive" size="sm" className="w-full">
                  <DoorOpen className="h-4 w-4" />
                  Résilier / Sortie du locataire
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Sortie effective du locataire</DialogTitle>
                  <DialogDescription>
                    Le bail passe en « Résilié », les lots sont libérés et la dernière échéance est facturée au prorata
                    des jours occupés (brouillon à valider).
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="space-y-1">
                    <Label htmlFor="exit-date">Date de sortie (remise des clés)</Label>
                    <Input id="exit-date" type="date" value={exitDate} onChange={(e) => setExitDate(e.target.value)} />
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="exit-inventory"
                      type="checkbox"
                      className="h-4 w-4"
                      checked={inventoryConforms}
                      onChange={(e) => setInventoryConforms(e.target.checked)}
                    />
                    <Label htmlFor="exit-inventory">État des lieux de sortie conforme à celui d&apos;entrée</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="exit-invoice"
                      type="checkbox"
                      className="h-4 w-4"
                      checked={createFinalInvoice}
                      onChange={(e) => setCreateFinalInvoice(e.target.checked)}
                    />
                    <Label htmlFor="exit-invoice">Créer la facture de la dernière période au prorata</Label>
                  </div>
                  {exitPreview && (
                    <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1">
                      <p>
                        Dernière période : du {fmtDate(exitPreview.prorata.periodStart)} au{" "}
                        {fmtDate(exitPreview.prorata.periodEnd)} — {exitPreview.prorata.occupiedDays}/
                        {exitPreview.prorata.totalDays} jours occupés
                      </p>
                      <p>
                        Loyer au prorata : <strong>{eur(exitPreview.prorata.totalHT)} HT</strong> (hors provisions)
                      </p>
                      <p>
                        Restitution du dépôt au plus tard le <strong>{fmtDate(exitPreview.depositDue)}</strong> (
                        {inventoryConforms ? "1 mois" : "2 mois"}, art. 22)
                      </p>
                    </div>
                  )}
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => onExitOpenChange(false)}>
                    Annuler
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={isPending || !exitDate}
                    onClick={() =>
                      run(
                        () => recordLeaseExit(societyId, { leaseId, exitDate, inventoryConforms, createFinalInvoice }),
                        "Sortie enregistrée : bail résilié",
                        (data) => {
                          onExitOpenChange(false);
                          for (const w of (data as { warnings?: string[] } | undefined)?.warnings ?? []) {
                            toast.warning(w, { duration: 12000 });
                          }
                        },
                      )
                    }
                  >
                    {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                    Confirmer la sortie
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        )}

        {terminated && (
          <>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-md border p-2">
                <p className="text-muted-foreground">Sortie effective</p>
                <p className="text-sm font-medium">{fmtDate(summary.exitDate)}</p>
              </div>
              <div className={`rounded-md border p-2 ${summary.depositOverdue ? "border-destructive/40 bg-destructive/5" : ""}`}>
                <p className="text-muted-foreground">Restitution du dépôt</p>
                <p className="text-sm font-medium">
                  {summary.depositRefundDueDate ? `avant le ${fmtDate(summary.depositRefundDueDate)}` : "—"}
                </p>
              </div>
            </div>

            {summary.latePenalty.amount > 0 && (
              <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <p>
                  Restitution en retard de {summary.latePenalty.monthsLate} mois commencé
                  {summary.latePenalty.monthsLate > 1 ? "s" : ""} : majoration de{" "}
                  <strong>{eur(summary.latePenalty.amount)}</strong> due au locataire (10 % du loyer mensuel hors charges
                  par mois commencé, art. 22 de la loi du 6 juillet 1989).
                </p>
              </div>
            )}

            <Separator />
            <div className="space-y-2">
              <p className="text-sm font-medium flex items-center gap-2">
                <Wallet className="h-4 w-4" />
                Dépôt de garantie
              </p>
              {summary.movements.length === 0 ? (
                <p className="text-xs text-muted-foreground">Aucune retenue ni restitution enregistrée.</p>
              ) : (
                <ul className="divide-y text-xs">
                  {summary.movements.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2 py-1.5">
                      <div className="min-w-0">
                        <Badge variant="outline" className="text-xs mr-1">
                          {MOVEMENT_LABELS[m.type] ?? m.type}
                        </Badge>
                        <span className="text-muted-foreground">{m.reason ?? fmtDate(m.createdAt)}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="tabular-nums">{eur(m.amount)}</span>
                        {m.type !== "ENCAISSEMENT" && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            aria-label="Supprimer le mouvement"
                            disabled={isPending}
                            onClick={() => run(() => deleteDepositMovement(societyId, m.id), "Mouvement supprimé")}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="grid grid-cols-[1fr_96px_auto] gap-2 items-end">
                <div className="space-y-1">
                  <Label htmlFor="retention-reason" className="text-xs">
                    Retenue (motif justifié)
                  </Label>
                  <Input
                    id="retention-reason"
                    placeholder="Ex : remise en peinture chambre (devis joint)"
                    value={retentionReason}
                    onChange={(e) => setRetentionReason(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="retention-amount" className="text-xs">
                    Montant
                  </Label>
                  <Input
                    id="retention-amount"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0,00"
                    value={retentionAmount}
                    onChange={(e) => setRetentionAmount(e.target.value)}
                    aria-invalid={amountError?.id === "retention-amount" || undefined}
                    aria-describedby={amountError?.id === "retention-amount" ? "retention-amount-error" : undefined}
                  />
                  {amountError?.id === "retention-amount" && (
                    <p id="retention-amount-error" role="alert" className="text-xs text-destructive">
                      {amountError.message}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isPending || !retentionReason || !retentionAmount}
                  onClick={() => {
                    const amount = checkedAmount("retention-amount", "Montant de la retenue", retentionAmount);
                    if (amount === null) return;
                    run(
                      () =>
                        addDepositRetention(societyId, {
                          leaseId,
                          reason: retentionReason,
                          amount,
                        }),
                      "Retenue enregistrée",
                      () => {
                        setRetentionReason("");
                        setRetentionAmount("");
                      },
                    );
                  }}
                >
                  Ajouter
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Les loyers et charges impayés sont repris du compte locataire : ne les saisissez pas en retenue.
              </p>
            </div>

            <Separator />
            <div className="space-y-1 text-sm">
              <p className="font-medium">Solde de tout compte</p>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Dépôt de garantie</span>
                <span className="tabular-nums">{eur(s.depositHeld)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Retenues</span>
                <span className="tabular-nums">− {eur(s.totalRetentions)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  Solde du compte locataire
                  {summary.draftInvoices.length > 0 ? " (dont facture de sortie en brouillon)" : ""}
                </span>
                <span className="tabular-nums">{s.balanceDue >= 0 ? `− ${eur(s.balanceDue)}` : `+ ${eur(-s.balanceDue)}`}</span>
              </div>
              {s.latePenalty > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Majoration de retard (art. 22)</span>
                  <span className="tabular-nums">+ {eur(s.latePenalty)}</span>
                </div>
              )}
              {s.refundsPaid > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Déjà restitué</span>
                  <span className="tabular-nums">− {eur(s.refundsPaid)}</span>
                </div>
              )}
              <Separator />
              {s.remainingDueByTenant > 0 ? (
                <div className="flex justify-between font-semibold text-destructive">
                  <span>Reste dû par le locataire</span>
                  <span className="tabular-nums">{eur(s.remainingDueByTenant)}</span>
                </div>
              ) : (
                <div className="flex justify-between font-semibold">
                  <span>Reste à restituer au locataire</span>
                  <span className="tabular-nums">{eur(s.remainingToRefund)}</span>
                </div>
              )}
            </div>

            {s.remainingToRefund > 0 && (
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                <div className="space-y-1">
                  <Label htmlFor="refund-amount" className="text-xs">
                    Montant restitué
                  </Label>
                  <Input
                    id="refund-amount"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0,00"
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    aria-invalid={amountError?.id === "refund-amount" || undefined}
                    aria-describedby={amountError?.id === "refund-amount" ? "refund-amount-error" : undefined}
                  />
                  {amountError?.id === "refund-amount" && (
                    <p id="refund-amount-error" role="alert" className="text-xs text-destructive">
                      {amountError.message}
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="refund-date" className="text-xs">
                    Date
                  </Label>
                  <Input id="refund-date" type="date" value={refundDate} onChange={(e) => setRefundDate(e.target.value)} />
                </div>
                <Button
                  size="sm"
                  disabled={isPending || !refundAmount || !refundDate}
                  onClick={() => {
                    const amount = checkedAmount("refund-amount", "Montant restitué", refundAmount);
                    if (amount === null) return;
                    run(
                      () => recordDepositRefund(societyId, { leaseId, amount, refundedAt: refundDate }),
                      "Restitution enregistrée",
                    );
                  }}
                >
                  Restituer
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
