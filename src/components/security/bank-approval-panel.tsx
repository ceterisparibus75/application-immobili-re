"use client";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { bankRequests, approveBankRequest } from "@/actions/bank-approval";
import { PasswordPromptDialog } from "./password-prompt-dialog";
import { Button } from "@/components/ui/button";

type Requests = Awaited<ReturnType<typeof bankRequests>>;
export function BankApprovalPanel({ societyId }: { societyId: string }) {
  const [rows, setRows] = useState<Requests>([]);
  const [active, setActive] = useState<Requests[number]>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    bankRequests(societyId).then(r => { if (live) setRows(r); }).catch(() => {
      if (live) toast.error("Demandes bancaires indisponibles.");
    });
    return () => { live = false; };
  }, [societyId]);
  return <>{rows.map(row => <div key={row.request} className="p-3 rounded border space-y-2 text-sm">
    <strong>{row.title} · {row.iban}</strong>
    <p>{!row.earliest ? "En attente de notification. Aucun changement ne sera appliqué."
      : (row.approved ? "Approuvé" : row.mine ? "Un autre administrateur doit approuver" : "À vérifier") +
        " · Application au plus tôt le " + new Date(row.earliest).toLocaleString("fr-FR")}</p>
    {row.earliest && !row.approved && !row.mine && <Button type="button" onClick={() => setActive(row)}>Vérifier et approuver</Button>}
  </div>)}
  {active && <PasswordPromptDialog open title={active.title} pending={busy}
    description={"Confirmez le bénéficiaire par un canal indépendant avant d’approuver. " + active.iban +
      (active.owner ? " Cette décision concerne toutes les sociétés du propriétaire." : "")}
    confirmLabel="Approuver" onCancel={() => setActive(undefined)} onSubmit={async password => {
      setBusy(true);
      try {
        const error = await approveBankRequest(societyId, active.request, active.owner, password, active.supplierId);
        if (error) toast.error(error);
        else { toast.success("Approbation enregistrée"); setRows(await bankRequests(societyId)); }
      } catch { toast.error("Vérifiez l’état de la demande avant de réessayer."); }
      finally { setBusy(false); setActive(undefined); }
    }} />}</>;
}
