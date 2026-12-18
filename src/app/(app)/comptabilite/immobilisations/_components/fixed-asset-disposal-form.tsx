"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, LogOut, Undo2 } from "lucide-react";
import { cancelFixedAssetDisposal, disposeFixedAsset } from "@/actions/fixed-asset-disposal";
import {
  buildFixedAssetDisposalPlan,
  FIXED_ASSET_DISPOSAL_REASON_LABELS,
  FIXED_ASSET_DISPOSAL_REASONS,
  type DisposalLineState,
  type FixedAssetDisposalReasonKey,
} from "@/lib/fixed-asset-disposal";
import { toAccountingDateKey } from "@/lib/accounting-dates";
import { checkNumberField, numberOrNull } from "@/lib/number-input";
import { formatCurrency } from "@/lib/utils";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/ui/confirm-dialog";

type DisposalAsset = {
  id: string;
  name: string;
  depreciableBase: number;
  residualValue: number;
  durationMonths: number;
  /** AAAA-MM-JJ */
  serviceStartDate: string;
  /** AAAA-MM-JJ */
  acquisitionDate: string;
};

const REASON_OPTIONS = FIXED_ASSET_DISPOSAL_REASONS.map((value) => ({
  value,
  label: FIXED_ASSET_DISPOSAL_REASON_LABELS[value],
}));

function isReason(value: string): value is FixedAssetDisposalReasonKey {
  return (FIXED_ASSET_DISPOSAL_REASONS as readonly string[]).includes(value);
}

/**
 * Écran de sortie d'une immobilisation (fiche). L'aperçu applique la même
 * règle que le serveur (`buildFixedAssetDisposalPlan`), qui recalcule tout
 * sous verrou à l'enregistrement.
 */
export function FixedAssetDisposalForm({
  societyId,
  asset,
  lines,
}: {
  societyId: string;
  asset: DisposalAsset;
  lines: Array<Omit<DisposalLineState, "status"> & { status: string }>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();
  // Jour civil de Paris (relecture A363) : en UTC, la date proposée entre
  // minuit et 1 h (2 h l'été) était la veille.
  const [disposalDate, setDisposalDate] = useState(() => toAccountingDateKey(new Date()));
  const [reason, setReason] = useState<FixedAssetDisposalReasonKey>("SALE");
  const [salePrice, setSalePrice] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

  const preview = useMemo(() => {
    const date = new Date(disposalDate);
    if (!disposalDate || Number.isNaN(date.getTime())) return null;
    try {
      const plan = buildFixedAssetDisposalPlan({
        asset: {
          depreciableBase: asset.depreciableBase,
          residualValue: asset.residualValue,
          durationMonths: asset.durationMonths,
          serviceStartDate: new Date(asset.serviceStartDate),
          acquisitionDate: new Date(asset.acquisitionDate),
        },
        lines: lines.map((line) => ({ ...line, status: line.status as DisposalLineState["status"] })),
        disposalDate: date,
        salePrice: numberOrNull(salePrice),
      });
      return { plan, error: null as string | null };
    } catch (planError) {
      return { plan: null, error: planError instanceof Error ? planError.message : "Sortie impossible" };
    }
  }, [asset, lines, disposalDate, salePrice]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setErrorField(null);
    const priceError = checkNumberField({ id: "salePrice", label: "Prix de cession", value: salePrice, min: 0.01 });
    if (priceError) {
      setError(priceError.message);
      setErrorField(priceError.id);
      return;
    }
    if (!disposalDate) {
      setError("Date de sortie : champ obligatoire.");
      setErrorField("disposalDate");
      return;
    }
    const ok = await confirm({
      title: `Enregistrer la sortie de « ${asset.name} » ?`,
      description:
        "Les écritures (dotation jusqu'à la sortie, sortie de l'actif et, s'il y a un prix, produit de cession) sont créées en brouillon. " +
        "La sortie reste annulable tant qu'elles ne sont pas validées.",
      confirmLabel: "Enregistrer la sortie",
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await disposeFixedAsset(societyId, {
        fixedAssetId: asset.id,
        disposalDate: new Date(disposalDate),
        reason,
        salePrice: numberOrNull(salePrice),
        comment: comment.trim() || undefined,
      });
      if (result.success) {
        toast.success("Sortie enregistrée : écritures créées en brouillon");
        router.refresh();
      } else {
        setError(result.error ?? "Erreur lors de l'enregistrement de la sortie");
      }
    });
  }

  const plan = preview?.plan ?? null;
  const priceCents = plan?.priceCents ?? null;
  const result = plan ? ((priceCents ?? 0) - plan.netBookValueCents) / 100 : null;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <p className="text-muted-foreground">
        Cession ou mise au rebut : l&apos;application passe la dotation au prorata jusqu&apos;à la date de sortie, sort
        l&apos;actif du bilan et, s&apos;il y a un prix, enregistre le produit de cession.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <Label htmlFor="disposalDate">Date de sortie *</Label>
          <Input
            id="disposalDate"
            type="date"
            value={disposalDate}
            aria-invalid={errorField === "disposalDate" || undefined}
            onChange={(event) => setDisposalDate(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="disposalReason">Motif *</Label>
          <NativeSelect
            id="disposalReason"
            value={reason}
            onChange={(event) => {
              if (isReason(event.target.value)) setReason(event.target.value);
            }}
            options={REASON_OPTIONS}
          />
        </div>
        <div>
          <Label htmlFor="salePrice">Prix de cession (facultatif)</Label>
          <Input
            id="salePrice"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={salePrice}
            aria-invalid={errorField === "salePrice" || undefined}
            aria-describedby={errorField === "salePrice" ? "disposal-error" : undefined}
            onChange={(event) => setSalePrice(event.target.value)}
          />
        </div>
        <div className="md:col-span-3">
          <Label htmlFor="disposalComment">Commentaire</Label>
          <Textarea id="disposalComment" value={comment} maxLength={2000} onChange={(event) => setComment(event.target.value)} />
        </div>
      </div>

      {preview?.error && (
        <div role="alert" className="rounded-md bg-warning/10 p-3 text-sm text-warning">
          {preview.error}
        </div>
      )}
      {plan && (
        <div className="grid gap-3 rounded-md border bg-muted/40 p-3 md:grid-cols-4">
          <div><div className="text-muted-foreground">Dotation jusqu&apos;à la sortie</div><span className="font-mono">{formatCurrency(plan.complementCents / 100)}</span></div>
          <div><div className="text-muted-foreground">Amortissements cumulés</div><span className="font-mono">{formatCurrency(plan.accumulatedCents / 100)}</span></div>
          <div><div className="text-muted-foreground">Valeur nette comptable</div><span className="font-mono">{formatCurrency(plan.netBookValueCents / 100)}</span></div>
          <div>
            <div className="text-muted-foreground">Résultat de sortie</div>
            <span className="font-mono">{formatCurrency(result ?? 0)}</span>
          </div>
        </div>
      )}

      {error && (
        <div id="disposal-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <div className="flex justify-end">
        <Button type="submit" disabled={isPending || !plan}>
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
          Enregistrer la sortie
        </Button>
      </div>
    </form>
  );
}

/** Annulation d'une sortie dont les écritures sont encore en brouillon. */
export function CancelDisposalButton({ societyId, fixedAssetId }: { societyId: string; fixedAssetId: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();

  async function handleClick() {
    const ok = await confirm({
      title: "Annuler la sortie ?",
      description:
        "Les écritures de la sortie (brouillons) sont supprimées et le plan d'amortissement est rétabli : l'immobilisation redevient en service.",
      confirmLabel: "Annuler la sortie",
      destructive: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await cancelFixedAssetDisposal(societyId, { fixedAssetId });
      if (result.success) {
        toast.success("Sortie annulée : plan d'amortissement rétabli");
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de l'annulation de la sortie");
      }
    });
  }

  return (
    <Button type="button" variant="outline" onClick={handleClick} disabled={isPending}>
      {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
      Annuler la sortie
    </Button>
  );
}
