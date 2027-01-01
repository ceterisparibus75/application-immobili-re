"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { reviewInvoice } from "@/actions/invoice-clearance";
import { LATE_PAYMENT_MENTION } from "@/lib/late-payment-mentions";

export function InvoiceClearance({societyId,id,version,canWrite,identified,approvedAt,quality}:{
  societyId:string; id:string; version:string; canWrite:boolean; identified:boolean;
  approvedAt?:string; quality?:"private"|"professional";
}) {
  const router = useRouter();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  async function save(input:unknown) {
    setBusy(true);
    setFailed(false);
    try {
      if (await reviewInvoice(societyId,id,version,input)) router.refresh();
      else setFailed(true);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <section className="max-w-md rounded border p-3 text-sm">
    <h2 className="font-semibold">Vérification avant diffusion</h2>
    <p role="status">{approvedAt ? (quality==="private"?"Particulier":"Professionnel")+" confirmé le "+new Date(approvedAt).toLocaleDateString("fr-FR") :
      "Envoi suspendu. Qualité et conditions à vérifier."}</p>
    {!identified && <p>Vérifiez les lignes de facture, l’identité, les identifiants et le rattachement au bail dans les fiches concernées.</p>}
    {canWrite && identified && (approvedAt ?
      <button type="button" disabled={busy} onClick={()=>save(null)}>Retirer la validation</button> :
      <form onSubmit={event=>{
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void save({quality:data.get("quality"),operation:data.get("operation"),clause:data.get("clause"),
          evidence:data.get("evidence"),verified:data.has("verified")});
      }}>
        <fieldset disabled={busy} className="grid gap-2">
          <label>Destinataire <select name="quality" required defaultValue="">
            <option value="">Inconnu</option><option value="private">Particulier</option><option value="professional">Professionnel</option>
          </select></label>
          <label>Opération <select name="operation" required defaultValue="">
            <option value="">À vérifier</option><option value="personal">Personnelle</option><option value="business">Professionnelle</option>
          </select></label>
          <details><summary>Lire la mention standard</summary>{LATE_PAYMENT_MENTION}</details>
          <label>Clause <select name="clause" required defaultValue="">
            <option value="">Autre ou inconnue, rester en attente</option><option value="excluded">Pénalités et forfait sans objet</option>
            <option value="standard">Mention standard conforme au contrat</option>
          </select></label>
          <label>Référence du justificatif, sans donnée personnelle <input name="evidence" aria-describedby="evidence-format" required minLength={3} maxLength={64}/></label>
          <p id="evidence-format">De 3 à 64 caractères. Utilisez uniquement des lettres, des chiffres, des espaces, des points, des tirets, des barres obliques (/) et des tirets bas (_).</p>
          <label><input type="checkbox" required name="verified"/> J’ai vérifié ces trois points sur le justificatif de cette facture.</label>
          <button type="submit">Valider sans envoyer</button>
        </fieldset>
      </form>)}
    {failed && <p role="alert">Décision non confirmée. Actualisez et contrôlez les choix, la référence et vos droits.</p>}
  </section>;
}
