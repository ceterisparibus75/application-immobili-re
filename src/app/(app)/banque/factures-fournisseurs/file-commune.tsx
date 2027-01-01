import React from "react";
import type {Queue} from "@/lib/reception-file";
export function FileCommune({data,submit}:{data:Queue;submit:(form:FormData)=>Promise<void>}){
  const company=(id:string)=>data.companies.find(c=>c.id===id)?.name;
  const traces=data.items.reduce((total,r)=>total+r.count,0);
  return <section id="reception-commune" className="space-y-3 rounded-lg border p-4 text-sm">
    <h2 className="font-semibold">Réception commune · {data.items.length} pièce(s)</h2>
    {data.readOnly && <p className="break-words">
      Sociétés de la file commune · {data.companies.map(c=>c.name).join(" / ")}.
      {" "}{traces} {traces===1?"trace":"traces"} de réception pour {data.items.length} {data.items.length===1?"original":"originaux"}.
      {" "}Un relevé complet indique que la boîte a été parcourue sur la période prévue. Seules les pièces reconnues apparaissent ici.
    </p>}
    <p>{data.enabled?"Collecte autorisée":"Collecte suspendue"} · {data.last?
      "Dernier relevé complet "+new Date(data.last).toLocaleString("fr-FR",{timeZone:"Europe/Paris"}):"Aucun relevé complet confirmé"}</p>
    {data.readOnly?<p>Consultation seule. Vérifiez le destinataire, les doublons, les appels déjà enregistrés et les règlements. Les indésirables et les pièces non reconnues restent à examiner dans la messagerie. Aucun paiement ni import automatique.</p>:<p>Vérifiez l’original, le syndic, les doublons et les règlements. Attribuer une pièce ne crée ni facture ni paiement.</p>}
    {data.items.map(r=><article key={r.digest} className="space-y-2 border-t pt-3">
      <h3 className="font-medium">{r.kind==="call"?"Appel de charges":r.kind==="invoice"?"Facture":"Pièce"} · {r.issuer??"Émetteur inconnu"} · {r.reference??r.digest.slice(0,12)}</h3>
      <p>{r.date} {r.cents!=null && (r.cents/100).toLocaleString("fr-FR",{minimumFractionDigits:2})} {r.currency} · {r.count} trace(s) de réception</p>
      {r.occurrences.length>0 && <p>Pièce répétée dans un même courriel · positions {r.occurrences.join(", ")} · un seul original conservé.</p>}
      <a className="underline" href={"/banque/factures-fournisseurs/original?id="+r.digest}>Télécharger l’original</a>
      {data.readOnly && !r.assigned && <p className="font-medium">
        {r.suggested && company(r.suggested) ? "Société suggérée à vérifier · "+company(r.suggested) : "Société à identifier"} · Aucune attribution enregistrée
      </p>}
      {r.recipientWarning && <p>Revue humaine · {r.recipientWarning}. Comparer le bloc acheteur du PDF, le XML éventuel et les annexes. Un SIREN déduit ne suffit pas.</p>}
      {r.reason && !r.filing && <p role="status">Bloquée · {r.reason}</p>}
      {r.filing && <p>Classée avec preuve · {r.filing.proof} · {r.filing.decided}</p>}
      {!data.readOnly && r.canFile && data.enabled && <form action={submit} className="space-y-2">
        <p>Correspondance exacte trouvée · {r.target}. Règlement enregistré. Vérifier la preuve avant de classer.</p>
        <input type="hidden" name="digest" value={r.digest}/><input type="hidden" name="revision" value={r.revision}/>
        <input type="hidden" name="mode" value="file"/>
        <label>Référence de la preuve<input required name="proof" minLength={5} maxLength={160} className="block rounded border p-2"/></label>
        <label>Motif du classement<input required name="reason" minLength={5} maxLength={240} className="block rounded border p-2"/></label>
        <button type="submit" className="rounded border p-2">Classer sans créer de dette</button>
      </form>}
      {r.assigned?<p>Attribution enregistrée · {company(r.assigned)} · {r.decided} · {r.note}</p>:
       !data.readOnly && !r.reason && data.enabled?<form action={submit} className="flex flex-wrap gap-3 items-end">
        <input type="hidden" name="digest" value={r.digest}/><input type="hidden" name="revision" value={r.revision}/>
        <label>Société à confirmer<select required name="society" defaultValue="" className="block rounded border p-2">
          <option value="">Choisir après vérification</option>
          {data.companies.filter(c=>!r.suggested||r.suggested===c.id).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <label>Justificatif contrôlé<input required minLength={5} maxLength={240} name="reason" className="block rounded border p-2"/></label>
        <button className="rounded border p-2 font-semibold" type="submit">Attribuer sans importer</button>
       </form>:null}
    </article>)}
  </section>;
}
