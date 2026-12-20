"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmSupplierInvoiceIban } from "@/actions/supplier-invoice-iban";

type Props = {
  societyId: string;
  invoiceId: string;
  currentMasked: string;
  knownMasked: string[];
  acknowledged: boolean;
};

/**
 * Alerte « changement de RIB » : l'IBAN de la facture diffère de ceux des
 * factures déjà validées du même fournisseur. Le virement reste bloqué tant que
 * l'IBAN n'est pas confirmé après vérification par un autre canal.
 */
export function IbanMismatchAlert({ societyId, invoiceId, currentMasked, knownMasked, acknowledged }: Props) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const [pending, startTransition] = useTransition();

  if (acknowledged) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-warning-border bg-warning-soft p-4 text-sm text-warning">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
        <p>
          IBAN différent des factures précédentes de ce fournisseur ({currentMasked}), confirmé après vérification.
        </p>
      </div>
    );
  }

  function confirm() {
    startTransition(async () => {
      const result = await confirmSupplierInvoiceIban(societyId, invoiceId, password);
      setPassword("");
      if (result.success) {
        toast.success("IBAN confirmé : le virement est débloqué");
        router.refresh();
      } else {
        toast.error(result.error ?? "Confirmation impossible");
      }
    });
  }

  return (
    <div role="alert" className="rounded-xl border border-danger-border bg-danger-soft p-4 text-sm text-danger space-y-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
        <div className="space-y-1">
          <p className="font-semibold">Attention : IBAN différent des factures précédentes de ce fournisseur</p>
          <p>
            IBAN de cette facture : <span className="font-mono">{currentMasked}</span> — IBAN déjà utilisé
            {knownMasked.length > 1 ? "s" : ""} : <span className="font-mono">{knownMasked.join(", ")}</span>.
          </p>
          <p>
            Un changement de coordonnées bancaires annoncé par courriel ou sur une facture est le procédé habituel de
            la fraude au virement. Appelez le fournisseur à un numéro déjà connu (pas celui de la facture) avant de
            payer. Le virement SEPA et le paiement Qonto restent bloqués jusqu&apos;à votre confirmation.
          </p>
        </div>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        J&apos;ai vérifié ce nouvel IBAN directement auprès du fournisseur
      </label>
      <label>Mot de passe actuel <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
      <Button size="sm" variant="destructive" disabled={!checked || pending} onClick={confirm}>
        {pending ? "Confirmation…" : "Confirmer l'IBAN"}
      </Button>
    </div>
  );
}
