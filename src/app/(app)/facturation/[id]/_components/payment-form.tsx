"use client";

import { useState } from "react";
import { toCents } from "@/lib/money-cents";
import { toast } from "sonner";
import { recordPayment } from "@/actions/invoice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { checkNumberField, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

const PAYMENT_METHODS = ["Virement", "Chèque", "Prélèvement", "Espèces", "Autre"];

/** Date du jour au format AAAA-MM-JJ, à l'heure de Paris. */
function todayInParis(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
}

export default function PaymentForm({
  invoiceId,
  societyId,
  remaining,
  fromQueue = false,
}: {
  fromQueue?: boolean;
  invoiceId: string;
  societyId: string;
  /** Reste à payer sur la facture, proposé par défaut comme montant. */
  remaining?: number;
}) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const errorRef = useScrollToError<HTMLParagraphElement>(error);

  if (!showForm) {
    return (
      <Button onClick={() => setShowForm(true)} variant="default" size="sm">
        Enregistrer un paiement
      </Button>
    );
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setErrorField(null);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Montant saisi en texte (virgule acceptée) : contrôlé et converti à l'envoi.
    const amountError = checkNumberField({ id: "amount", label: "Montant", value: data.amount ?? "", required: true, min: 0.01, max: fromQueue ? remaining : undefined });
    if (amountError) {
      setError(amountError.message);
      setErrorField(amountError.id);
      return;
    }

    setIsLoading(true);
    const result = await recordPayment(societyId, {
      invoiceId,
      amount: numberOr(data.amount ?? "", 0),
      paidAt: data.paidAt!,
      method: data.method || null,
      reference: data.reference || null,
    }, ...(remaining === undefined ? [] : fromQueue ? [toCents(remaining)] : [undefined, toCents(remaining)])).catch(() => ({
      success: false, error: "Réponse indisponible. Vérifiez les règlements avant de réessayer.",
    }));

    setIsLoading(false);

    if (result.success) {
      if (fromQueue) {
        toast.success("Paiement enregistré.");
        window.dispatchEvent(new Event("work-queue:changed"));
      }
      router.refresh();
      setShowForm(false);
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border rounded-md p-4">
      <p className="text-sm font-medium">Nouveau paiement</p>

      {error && (
        <p id="payment-form-error" ref={errorRef} tabIndex={-1} role="alert" className="text-xs text-destructive outline-none">{error}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="amount" className="text-xs">Montant (€) *</Label>
          <Input
            id="amount"
            name="amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            defaultValue={remaining && remaining > 0 ? remaining.toFixed(2).replace(".", ",") : undefined}
            aria-invalid={errorField === "amount" || undefined}
            aria-describedby={errorField === "amount" ? "payment-form-error" : undefined}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="paidAt" className="text-xs">Date de paiement *</Label>
          <Input id="paidAt" name="paidAt" type="date" defaultValue={todayInParis()} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="method" className="text-xs">Mode de paiement</Label>
          <select
            id="method"
            name="method"
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">—</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="reference" className="text-xs">Référence</Label>
          <Input
            id="reference"
            name="reference"
            placeholder="N° de virement..."
          />
        </div>
      </div>

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={isLoading}>
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            "Valider"
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowForm(false)}
        >
          Annuler
        </Button>
      </div>
    </form>
  );
}
