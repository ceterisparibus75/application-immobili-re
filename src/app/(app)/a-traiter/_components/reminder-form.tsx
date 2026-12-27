"use client";
import Link from "next/link";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { sendRefacturationReminder } from "@/actions/refacturation-reminder";
import { sendManualReminder } from "@/actions/reminder";
import { setWorkItemState } from "@/actions/work-items";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import type { ReminderLevel } from "@/generated/prisma/client";

export function ReminderForm({ societyId, invoiceId, email, cents, lastId, lastLabel, refacturationTenantId }: {
  societyId: string; invoiceId: string; email: string; cents: number; lastId: string | null; lastLabel: string | null; refacturationTenantId?: string;
}) {
  const router = useRouter();
  const [level, setLevel] = useState<ReminderLevel>("RELANCE_1");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  function send() {
    if (pending || locked) return;
    setError("");
    start(async () => {
      try {
        const result = refacturationTenantId
          ? await sendRefacturationReminder(societyId, invoiceId, { tenantId: refacturationTenantId, email, cents, lastId })
          : await sendManualReminder(societyId, invoiceId, level, { email, cents, lastId });
        if (!result.success || result.error) {
          setError(result.error ?? "Relance non envoyée.");
          return;
        }
        setLocked(true);
        const saved = await setWorkItemState(societyId, { itemKey: `invoice_overdue:${invoiceId}`, action: "done" })
          .catch(() => null);
        if (saved?.success) toast.success("Relance envoyée et tâche classée.");
        else toast.warning("Relance envoyée. Vérifiez le classement de la tâche avant tout nouvel envoi.");
        window.dispatchEvent(new Event("work-queue:changed"));
        router.refresh();
      } catch {
        setLocked(true);
        setError("Envoi non confirmé. Vérifiez l’historique avant de réessayer.");
      }
    });
  }
  return (
    <div className="space-y-3 rounded-xl border p-4 text-sm">
      <h3 className="font-semibold">{refacturationTenantId ? "Rappel amiable de facture" : "Relancer par e-mail"}</h3>
      {refacturationTenantId && <p>Cette refacturation est sans bail. Le rappel sera adressé au destinataire de la facture, sans mention de loyer.</p>}
      <p className="break-all">{email}</p>
      <p className="text-muted-foreground">{lastLabel ?? "Aucune relance envoyée pour cette facture."}</p>
      {!refacturationTenantId && <select aria-label="Niveau de relance" className="w-full rounded-md border bg-background p-2"
        value={level} disabled={locked || pending} onChange={event => setLevel(event.target.value as ReminderLevel)}>
        <option value="RELANCE_1">Rappel amiable</option>
        <option value="RELANCE_2">Relance formelle</option>
        <option value="MISE_EN_DEMEURE">Mise en demeure</option>
      </select>}
      <p>La relance portera sur {formatCurrency(cents / 100)} TTC. L’envoi classera cette tâche pour vous. La facture restera impayée.</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {level === "MISE_EN_DEMEURE" && (
        <Link className="text-sm underline" href="/courriers/mise_en_demeure">Préparer une LRAR</Link>
      )}
      <Button onClick={send} disabled={pending || locked}>
        {pending ? "Envoi en cours…" : refacturationTenantId ? "Envoyer le rappel de facture" : level === "MISE_EN_DEMEURE" ? "Envoyer la mise en demeure" : "Envoyer la relance"}
      </Button>
    </div>
  );
}
