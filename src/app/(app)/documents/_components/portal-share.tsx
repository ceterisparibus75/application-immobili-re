"use client";
import { useEffect, useState } from "react";
import { portalShare } from "@/actions/portal-share";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "sonner";

export function PortalShare({ societyId, documentId, versionId }: {
  societyId: string; documentId: string; versionId: string;
}) {
  const [state, setState] = useState<Awaited<ReturnType<typeof portalShare>>>(null);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    portalShare(societyId, documentId, versionId, "status").then(s => { if (mounted) setState(s); });
    return () => { mounted = false; };
  }, [societyId, documentId, versionId]);
  if (!state || (!state.canShare && !state.count)) return null;
  async function change(intent: "share" | "revoke") {
    if (!state || busy || !(await confirm({ title: intent === "share"
      ? "Partager cette version avec les adresses habilitées du locataire et ses mandataires autorisés ?"
      : "Retirer tout accès du portail à ce document ?", destructive: intent === "revoke" }))) return;
    setBusy(true);
    try {
      const result = await portalShare(societyId, documentId, versionId, intent, state.tenantId);
      if (!result) { toast.error("Opération refusée. Rechargez la fiche."); return; }
      toast.success(intent === "share" ? "Version partagée" : "Partage révoqué");
      setState(await portalShare(societyId, documentId, versionId, "status"));
    } finally { setBusy(false); }
  }
  return <section className="space-y-2 border-y py-3">
    <strong>Portail locataire</strong>
    <p>Chaque nouvelle version nécessite un nouveau partage.</p>
    {state.canShare && <button type="button" className="underline" disabled={busy} onClick={() => change("share")}>Partager cette version</button>}
    {state.count > 0 && <button type="button" className="block text-destructive underline" disabled={busy} onClick={() => change("revoke")}>Révoquer le partage</button>}
  </section>;
}
