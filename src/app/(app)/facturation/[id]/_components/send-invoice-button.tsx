"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Send } from "lucide-react";
import { toast } from "sonner";

type Props = {
  invoiceId: string;
  societyId: string;
  alreadySent?: boolean;
  /** Action principale de la fiche (facture validée non envoyée) : variante pleine. */
  primary?: boolean;
};

export function SendInvoiceButton({ invoiceId, alreadySent = false, primary = false }: Props) {
  const router = useRouter();
  const [sending, setSending] = useState(false);

  async function handleSend() {
    setSending(true);
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/send-email`, { method: "POST" });
      const data = await res.json() as { success?: boolean; resent?: boolean; error?: { message?: string } };
      if (res.ok && data.success) {
        router.refresh();
        window.dispatchEvent(new Event("work-queue:changed"));
        toast.success(data.resent || alreadySent ? "Facture renvoyée par email au locataire" : "Facture envoyée par email au locataire");
      } else {
        toast.error(data.error?.message ?? "Erreur lors de l'envoi");
      }
    } catch {
      toast.error("Erreur lors de l'envoi");
    }
    setSending(false);
  }

  return (
    <Button variant={primary ? "default" : "outline"} size="sm" onClick={handleSend} disabled={sending}>
      <Send className="h-4 w-4" />
      {sending ? "Envoi…" : alreadySent ? "Renvoyer au locataire" : "Envoyer au locataire"}
    </Button>
  );
}
