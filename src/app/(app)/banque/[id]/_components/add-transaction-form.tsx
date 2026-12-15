"use client";

import { useState } from "react";
import { createBankTransaction } from "@/actions/bank";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { checkNumberField, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

export default function AddTransactionForm({
  bankAccountId,
  societyId,
}: {
  bankAccountId: string;
  societyId: string;
}) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError<HTMLParagraphElement>(error);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setErrorField(null);
    const form = e.currentTarget;

    const formData = new FormData(form);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;

    // Montant saisi en texte (virgule et signe moins acceptés) : contrôlé et converti à l'envoi.
    const amountError = checkNumberField({ id: "amount", label: "Montant", value: data.amount ?? "", required: true });
    if (amountError) {
      setError(amountError.message);
      setErrorField(amountError.id);
      return;
    }

    setIsLoading(true);

    const result = await createBankTransaction(societyId, {
      bankAccountId,
      transactionDate: data.transactionDate!,
      amount: numberOr(data.amount ?? "", 0),
      label: data.label!,
      reference: data.reference || null,
      category: data.category || null,
    });

    setIsLoading(false);

    if (result.success) {
      form.reset();
      router.refresh();
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && (
        <p id="add-transaction-error" ref={errorRef} tabIndex={-1} role="alert" className="text-xs font-medium text-danger bg-danger-soft px-3 py-2 rounded-lg outline-none">{error}</p>
      )}

      <div className="space-y-1">
        <Label htmlFor="transactionDate" className="text-xs text-[var(--color-brand-deep)]">Date *</Label>
        <Input id="transactionDate" name="transactionDate" type="date" required className="border-border/60 rounded-lg focus:ring-[var(--color-brand-blue)]" />
      </div>

      <div className="space-y-1">
        <Label htmlFor="label" className="text-xs text-[var(--color-brand-deep)]">Libellé *</Label>
        <Input
          id="label"
          name="label"
          placeholder="Ex: Loyer lot 12 - janvier"
          required
          className="border-border/60 rounded-lg"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="amount" className="text-xs text-[var(--color-brand-deep)]">
          Montant (€) — négatif pour une sortie *
        </Label>
        <Input
          id="amount"
          name="amount"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Ex : 1500 ou -350,50"
          aria-invalid={errorField === "amount" || undefined}
          aria-describedby={errorField === "amount" ? "add-transaction-error" : undefined}
          required
          className="border-border/60 rounded-lg"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="reference" className="text-xs text-[var(--color-brand-deep)]">Référence</Label>
        <Input
          id="reference"
          name="reference"
          placeholder="N° de virement..."
          className="border-border/60 rounded-lg"
        />
      </div>

      <Button type="submit" size="sm" className="w-full bg-brand-gradient-soft hover:opacity-90 text-white rounded-lg" disabled={isLoading}>
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          "Ajouter"
        )}
      </Button>
    </form>
  );
}
