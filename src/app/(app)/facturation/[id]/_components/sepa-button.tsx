"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogTrigger, DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Banknote, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { triggerSepaPayment } from "@/actions/sepa";
import { formatCurrency } from "@/lib/utils";
import { checkNumberField, numberOr } from "@/lib/number-input";

type SepaButtonProps = {
  invoiceId: string;
  societyId: string;
  mandateId: string;
  mandateRef: string | null;
  ibanLast4: string | null;
  remaining: number;
};

export function SepaButton({
  invoiceId, societyId, mandateId,
  mandateRef, ibanLast4, remaining,
}: SepaButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // Montant saisi en texte (virgule acceptée) : contrôlé et converti à l'envoi.
  const [amount, setAmount] = useState(String(remaining).replace(".", ","));
  const [amountError, setAmountError] = useState("");
  const [chargeDate, setChargeDate] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = checkNumberField({ id: "sepa-amount", label: "Montant", value: amount, required: true, min: 0.01 });
    setAmountError(err?.message ?? "");
    if (err) {
      document.getElementById("sepa-amount")?.focus();
      return;
    }
    setLoading(true);
    const result = await triggerSepaPayment(societyId, {
      mandateId,
      invoiceId,
      amount: numberOr(amount, 0),
      chargeDate: chargeDate || undefined,
    });
    setLoading(false);
    if (result.success) {
      toast.success("Prélèvement SEPA déclenché");
      setOpen(false);
      router.refresh();
    } else {
      toast.error(result.error ?? "Erreur");
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1">
          <Banknote className="h-4 w-4" />
          SEPA
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Prélèvement SEPA</DialogTitle>
          <DialogDescription>
            Mandat {mandateRef ?? "—"} (****{ibanLast4 ?? "—"})
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label htmlFor="sepa-amount">Montant (reste : {formatCurrency(remaining)})</Label>
            <Input
              id="sepa-amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={amountError ? "sepa-amount-error" : undefined}
              required
            />
            {amountError && (
              <p id="sepa-amount-error" role="alert" className="mt-1 text-xs text-destructive">{amountError}</p>
            )}
          </div>
          <div>
            <Label>Date de prélèvement (optionnel)</Label>
            <Input
              type="date"
              value={chargeDate}
              onChange={(e) => setChargeDate(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={loading} className="w-full">
            {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Lancer le prélèvement
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
