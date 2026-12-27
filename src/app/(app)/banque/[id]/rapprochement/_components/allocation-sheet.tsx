"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  getAllocationContextForTransaction,
  reconcileTransactionWithAllocations,
  type AllocationContext,
} from "@/actions/bank-reconciliation";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CheckCircle2, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { checkNumberFields, numberOr } from "@/lib/number-input";
import { toCents } from "@/lib/money-cents";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

interface Props {
  societyId: string;
  transactionId: string | null;
  onClose: () => void;
}

interface LineSelection {
  selected: boolean;
  /** Montant alloué pour cette ligne, tel que saisi (virgule acceptée, champ effaçable). */
  amount: string;
}

export function AllocationSheet(props: Props) {
  return props.transactionId ? <OpenAllocationSheet key={JSON.stringify([props.societyId, props.transactionId])} {...props} transactionId={props.transactionId} /> : null;
}

function OpenAllocationSheet({ societyId, transactionId, onClose }: Props & { transactionId: string }) {
  const router = useRouter();
  const [ctx, setCtx] = useState<AllocationContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTenantId, setActiveTenantId] = useState<string | null>(null);
  const [selections, setSelections] = useState<Map<string, LineSelection>>(new Map());
  const [creditExcess, setCreditExcess] = useState(false);
  const [isPending, startTransition] = useTransition();
  // Erreur de saisie d'un montant (champ fautif : aria-invalid).
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

  function applySuggestionFromGroup(group: AllocationContext["groups"][number]) {
    setCreditExcess(false);
    const exact = group.suggestions.find((s) => s.delta === 0) ?? group.suggestions[0];
    const map = new Map<string, LineSelection>();
    for (const inv of group.invoices) {
      const selected = !!exact && exact.invoiceIds.includes(inv.id);
      map.set(inv.id, {
        selected,
        amount: String(inv.remaining).replace(".", ","),
      });
    }
    setSelections(map);
  }

  useEffect(() => {
    let current = true;
    getAllocationContextForTransaction(societyId, transactionId)
      .then((data) => {
        if (!current) return;
        if (!data || data.transactionId !== transactionId) {
          setError("Virement indisponible. Actualisez le rapprochement.");
          return;
        }
        setCtx(data);
        // Ne pas substituer un autre locataire au bénéficiaire d’un reliquat.
        const exactGroups = data.groups.filter((g) =>
          g.suggestions.some((s) => s.delta === 0),
        );
        const initial = data.closedCredit || data.groups.length === 1 && !data.alreadyAllocated
          ? data.groups[0]
          : data.alreadyAllocated > 0
            ? data.groups.find(g => g.tenantId === data.soleBeneficiaryId)
            : exactGroups.length === 1 ? exactGroups[0] : null;
        if (initial) {
          setActiveTenantId(initial.tenantId);
          applySuggestionFromGroup(initial);
        } else {
          setActiveTenantId(null);
          setSelections(new Map());
        }
      })
      .catch(() => { if (current) setError("Chargement impossible. Fermez puis rouvrez la ventilation."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
     
  }, [transactionId, societyId]);


  function selectTenant(tenantId: string) {
    setError("");
    setErrorField(null);
    setActiveTenantId(tenantId);
    const group = ctx?.groups.find((g) => g.tenantId === tenantId);
    if (group) applySuggestionFromGroup(group);
  }

  function toggleLine(invoiceId: string) {
    setCreditExcess(false);
    const next = new Map(selections);
    const current = next.get(invoiceId);
    const invoice = activeGroup?.invoices.find(inv => inv.id === invoiceId);
    if (!current || !invoice) return;
    const available = Math.max(0, Math.min(toCents(invoice.remaining), toCents(delta)));
    next.set(invoiceId, {
      selected: !current.selected,
      amount: current.selected ? current.amount : String(available / 100).replace(".", ","),
    });
    setSelections(next);
  }

  function updateLineAmount(invoiceId: string, value: string) {
    setCreditExcess(false);
    const next = new Map(selections);
    const current = next.get(invoiceId);
    if (current) next.set(invoiceId, { ...current, amount: value });
    setSelections(next);
  }

  const activeGroup = ctx?.groups.find((g) => g.tenantId === activeTenantId) ?? null;
  const canCredit = !!ctx && !ctx.closedCredit &&
    (ctx.alreadyAllocated === 0 || ctx.soleBeneficiaryId === activeTenantId);
  const selectedLines = activeGroup
    ? activeGroup.invoices.filter((inv) => selections.get(inv.id)?.selected)
    : [];
  const totalAllocated = selectedLines.reduce(
    (s, inv) => s + numberOr(selections.get(inv.id)?.amount ?? "", 0),
    0,
  );
  const txAmount = ctx?.remaining ?? 0;
  const delta = (toCents(txAmount) - toCents(totalAllocated)) / 100;
  const isExact = delta === 0;
  const isOver = delta < 0;
  const isUnder = delta > 0;
  const overAmount = isOver ? -delta : 0;

  function handleSubmit() {
    if (!transactionId || !activeGroup) return;
    setError("");
    setErrorField(null);
    if (selectedLines.length === 0) {
      toast.error("Sélectionnez au moins une facture");
      return;
    }
    // Montants saisis en texte : contrôlés à l'envoi, l'erreur pointe la ligne fautive.
    const amountError = checkNumberFields(
      selectedLines.map((inv) => ({
        id: `allocation-${inv.id}`,
        label: `Montant alloué à ${inv.invoiceNumber ?? "la facture brouillon"}`,
        value: selections.get(inv.id)?.amount ?? "",
        required: true,
        min: 0.01,
        max: inv.remaining,
      })),
    );
    if (amountError) {
      setError(amountError.message);
      setErrorField(amountError.id);
      return;
    }
    if (isOver) {
      toast.error(
        `Ventilation totale (${totalAllocated.toFixed(2)} €) dépasse le virement (${txAmount.toFixed(2)} €)`,
      );
      return;
    }

    const allocations = selectedLines.map((inv) => ({
      invoiceId: inv.id,
      amount: numberOr(selections.get(inv.id)!.amount, 0),
    }));

    const invalid = allocations.find(line => toCents(line.amount) / 100 !== line.amount);
    if (invalid) {
      setErrorField(`allocation-${invalid.invoiceId}`);
      setError("Saisissez un montant avec deux décimales au maximum.");
      return;
    }
    startTransition(async () => {
      const result = await reconcileTransactionWithAllocations(
        societyId,
        transactionId,
        allocations,
        { creditExcessToTenant: !!ctx?.closedCredit || (canCredit && creditExcess), expectedRemainingCents: toCents(txAmount) },
      );
      if (result.success) {
        const msg = ctx?.closedCredit ? "Crédit affecté au locataire" : isUnder && creditExcess
          ? `Virement clôturé avec un excédent de ${formatCurrency(delta)}`
          : "Virement ventilé avec succès";
        toast.success(msg);
        onClose();
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de la ventilation");
      }
    });
  }

  return (
    <Sheet open={transactionId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{ctx?.closedCredit ? "Affecter le reliquat" : "Ventiler ce virement"}</SheetTitle>
          <SheetDescription>
            Répartissez le virement sur une ou plusieurs factures impayées d&apos;un même locataire.
            {ctx?.closedCredit ? "Le crédit est déjà inclus au compte. Aucun nouvel encaissement." : "Vous pouvez laisser un surplus à ventiler. Si plusieurs locataires se partagent le virement, désignez le bénéficiaire du surplus avant de le clôturer."}
          </SheetDescription>
        </SheetHeader>

        {loading && (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Chargement des candidats…
          </div>
        )}

        {!loading && ctx && (
          <div className="space-y-4 py-4">
            {/* Bandeau récap virement */}
            <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1">
              <p className="font-medium">{ctx.transactionLabel}</p>
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>{formatDate(ctx.transactionDate)}</span>
                <span>
                  Montant {formatCurrency(ctx.transactionAmount)}
                  {ctx.alreadyAllocated > 0 && (
                    <> · Déjà ventilé {formatCurrency(ctx.alreadyAllocated)}</>
                  )}
                </span>
              </div>
              <p className="text-xs">
                Reste à ventiler :{" "}
                <span className="font-semibold text-foreground">{formatCurrency(ctx.remaining)}</span>
              </p>
            </div>

            {/* Sélecteur de locataire */}
            {ctx.groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Aucun locataire n&apos;a de factures impayées correspondant à ce virement.
              </p>
            ) : (
              <>
                <div>
                  <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                    Locataire
                  </Label>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {ctx.groups.map((g) => {
                      const hasExact = g.suggestions.some((s) => s.delta === 0);
                      const isActive = g.tenantId === activeTenantId;
                      return (
                        <button
                          key={g.tenantId}
                          onClick={() => selectTenant(g.tenantId)}
                          className={`px-3 py-1.5 rounded-md border text-sm transition ${
                            isActive
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background hover:bg-muted"
                          }`}
                        >
                          {g.tenantLabel}
                          {hasExact && (
                            <Sparkles className="inline-block h-3 w-3 ml-1.5" />
                          )}
                          <span className="ml-1.5 text-xs opacity-70">
                            ({g.invoices.length})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!activeGroup && <p className="text-sm">Sélectionnez le locataire dont vous souhaitez régler les factures.</p>}
                {activeGroup && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                        Factures impayées
                      </Label>
                      {activeGroup.suggestions.length > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => applySuggestionFromGroup(activeGroup)}
                        >
                          <Sparkles className="h-3 w-3" />
                          Re-suggérer
                        </Button>
                      )}
                    </div>
                    <div className="border rounded-md divide-y">
                      {activeGroup.invoices.map((inv) => {
                        const sel = selections.get(inv.id);
                        return (
                          <div
                            key={inv.id}
                            className="flex items-center gap-3 p-2.5 text-sm"
                          >
                            <input
                              type="checkbox"
                              aria-label={`Affecter à ${inv.invoiceNumber ?? inv.id}`}
                              disabled={!sel?.selected && delta <= 0}
                              checked={sel?.selected ?? false}
                              onChange={() => toggleLine(inv.id)}
                              className="h-4 w-4"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="font-medium">
                                {inv.invoiceNumber ?? "(brouillon)"}
                                <Badge variant="outline" className="ml-2 text-xs">
                                  {inv.invoiceType}
                                </Badge>
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Échue le {formatDate(inv.dueDate)} ·{" "}
                                {inv.paidSoFar > 0
                                  ? `Reste ${formatCurrency(inv.remaining)} / ${formatCurrency(inv.totalTTC)}`
                                  : `${formatCurrency(inv.totalTTC)}`}
                              </p>
                            </div>
                            {sel?.selected && (
                              <Input
                                id={`allocation-${inv.id}`}
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                aria-label={`Montant alloué à ${inv.invoiceNumber ?? "la facture brouillon"}`}
                                aria-invalid={errorField === `allocation-${inv.id}` || undefined}
                                aria-describedby={errorField === `allocation-${inv.id}` ? "allocation-error" : undefined}
                                value={sel.amount}
                                onChange={(e) => updateLineAmount(inv.id, e.target.value)}
                                className="w-28 text-right"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Récap totaux */}
                    <div className="rounded-md border p-3 space-y-1 text-sm">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Total alloué</span>
                        <span className="font-medium">{formatCurrency(totalAllocated)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Disponible</span>
                        <span>{formatCurrency(txAmount)}</span>
                      </div>
                      <div className="flex justify-between font-medium border-t pt-1 mt-1">
                        {isExact ? (
                          <>
                            <span className="text-success flex items-center gap-1">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Somme exacte
                            </span>
                            <span>—</span>
                          </>
                        ) : isOver ? (
                          <>
                            <span className="text-destructive">Excédent (dépassement)</span>
                            <span className="text-destructive">+{formatCurrency(overAmount)}</span>
                          </>
                        ) : (
                          <>
                            <span className="text-warning">
                              {!ctx.closedCredit && creditExcess ? "Surplus à la clôture" : "Reste à ventiler"}
                            </span>
                            <span>{formatCurrency(delta)}</span>
                          </>
                        )}
                      </div>

                      {isUnder && !ctx.closedCredit && !canCredit && (
                        <p className="text-xs">Le surplus restera ouvert. Choisissez son bénéficiaire après la ventilation.</p>
                      )}
                      {isUnder && canCredit && (
                        <label className="flex items-center gap-2 text-xs pt-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={creditExcess}
                            onChange={(e) => setCreditExcess(e.target.checked)}
                            className="h-3.5 w-3.5"
                          />
                          Clôturer le virement et créditer {formatCurrency(delta)} à {activeGroup.tenantLabel}
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {error && (
          <div id="allocation-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
            {error}
          </div>
        )}

        <SheetFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Annuler
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={loading || isPending || isOver || selectedLines.length === 0 || !activeGroup}
          >
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Valider la ventilation
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
