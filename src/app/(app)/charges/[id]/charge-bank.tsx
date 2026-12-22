"use client";
import { useState,useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Landmark, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { confirmChargeBank,searchChargeBank } from "@/actions/charge-bank";
import { explainChargeBank,searchChargeEvidence } from "@/actions/charge-bank-ai";
import { formatCurrency as eur,formatDate } from "@/lib/utils";

type Results=Awaited<ReturnType<typeof searchChargeBank>>;
export function ChargeBank({societyId,id}:{societyId:string;id:string}) {
  const [results,set]=useState<Results>();
  const [error,warn]=useState("");
  const [pending,start]=useTransition();
  const [query,search]=useState("");
  const [docs,show]=useState<Awaited<ReturnType<typeof searchChargeEvidence>>>([]);
  const [searched,markSearched]=useState(false);
  const [doc,choose]=useState("");
  const [ai,explain]=useState<Awaited<ReturnType<typeof explainChargeBank>>["result"]>();
  const confirm=useConfirm();
  const router=useRouter();
  function run(fn:()=>Promise<void>){
    warn("");
    start(async()=>{try{await fn();}catch{warn("Opération interrompue. Vérifiez le rapprochement avant de réessayer.");}});
  }
  async function save(c:Results["candidates"][number]){
    if(!c.token || !results) return;
    if(!await confirm({title:"Rapprocher "+eur(results.amount)+" ?",
      description:<span className="block max-h-[50vh] overflow-auto">
        {c.bankAccount.bankName} · {formatDate(c.transactionDate)} · {c.label}<br/>{c.plan}
        {results.items.map(i=><span className="block" key={i.id}>{i.building} · {i.label} · {eur(i.amount)}</span>)}
        Les dépenses indiquées seront marquées réglées. Aucun virement ne sera émis.</span>,confirmLabel:"Confirmer le rapprochement"})) return;
    run(async()=>{
      const outcome=await confirmChargeBank(societyId,{id,transactionId:c.id,token:c.token!,confirmed:true});
      if(outcome.error) return warn(outcome.error);
      set(await searchChargeBank(societyId,id)); router.refresh();
    });
  }
  const linked=results?.linked;
  return <section id="banque" className="space-y-3 rounded-xl border bg-card p-5 text-sm scroll-mt-36">
    <div className="flex items-center justify-between flex-wrap gap-2"><h2 className="font-semibold flex gap-2 items-center"><Landmark size={18}/>Règlement bancaire</h2>
      <Button size="sm" disabled={pending} onClick={()=>run(async()=>{explain(undefined);set(await searchChargeBank(societyId,id));})}>
        {pending?"Vérification…":results?"Actualiser":"Retrouver le règlement en banque"}</Button></div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {linked && <Link className="block rounded-md bg-success-soft text-success p-3" href={"/banque/"+linked.bankAccountId+"/rapprochement"}>
      Rapproché · {linked.bankAccount.bankName} · {formatDate(linked.transactionDate)} · {eur(linked.amount)}<br/>{linked.label}</Link>}
    {results && !linked && <>
      <p>{results.items.length} poste(s) · {eur(results.amount)} à retrouver. Recherche de 120 jours avant à 365 jours après la facture. Les paiements partiels ou groupés sont recherchés de 15 jours avant à 90 jours après, jusqu’à quatre fois le montant. Les scores sont indicatifs.</p>
      <details className="rounded-lg bg-muted/50 p-3">
        <summary className="cursor-pointer font-medium">Comparer avec un relevé de syndic de la GED</summary>
        <div className="flex gap-2 my-2"><Input value={query} onChange={e=>search(e.target.value)} placeholder="Nom ou référence du relevé" aria-label="Nom ou référence du relevé"/>
          <Button variant="outline" disabled={pending||query.trim().length<3} onClick={()=>run(async()=>{show(await searchChargeEvidence(societyId,query));markSearched(true);choose("");explain(undefined);})}>Chercher</Button></div>
        {searched&&!docs.length && <p>Aucun document trouvé pour cette recherche.</p>}
        {docs.map(d=><div key={d.id} className="flex gap-2 py-1"><label><input type="radio" disabled={pending} name="releve" checked={doc===d.id} onChange={()=>{choose(d.id);explain(undefined);}}/> {d.fileName}</label>
          <Link className="underline" target="_blank" href={"/documents?documentId="+d.id}>Lire</Link></div>)}
        {doc && <button disabled={pending} className="underline" onClick={()=>{choose("");explain(undefined);}}>Retirer le relevé</button>}
      </details>
      {!results.candidates.length ? <p>Aucun débit disponible dans cette recherche. <Link className="underline" href="/banque">Explorer les comptes</Link></p> : <>
        <Button size="sm" variant="outline" disabled={pending} onClick={()=>run(async()=>{
          explain(undefined);
          const a=await explainChargeBank(societyId,id,doc||undefined);explain(a.result);warn(a.error??"");
        })}><Sparkles size={16}/>Comparer avec l’IA {doc?"et le relevé":""}</Button>
        <p className="text-xs text-muted-foreground">Une lecture IA utilise les postes, le texte disponible de la facture, les débits proposés et le relevé sélectionné.</p>
        {ai && <div className="rounded-lg border p-3"><strong>{ai.id?"Confiance "+ai.confiance:"Correspondance incertaine"}</strong> · {ai.motif}
          {!ai.source && <p>Texte de la facture indisponible. Comparaison sur les données saisies.</p>}</div>}
      </>}
      {results.candidates.map(c=><article key={c.id} className="space-y-2 border-t pt-3">
        <div className="flex justify-between gap-2"><strong>{c.bankAccount.bankName} · {c.bankAccount.accountName} · {formatDate(c.transactionDate)}</strong><strong className="tabular-nums">{eur(c.amount)}</strong></div>
        <p>{c.label}</p>
        <p className="text-primary">{ai?.id===c.id && "Proposé par l’IA · "}Score {c.score}/100 · {c.reasons.join(" · ")}</p>
        <p className="text-xs text-muted-foreground">{c.plan}{!c.exact && " · écart "+eur(Math.abs(results.amount+c.amount))}</p>
        {c.token?<Button size="sm" disabled={pending} onClick={()=>save(c)}>Vérifier et rapprocher</Button>:
          <Link className="underline" href={"/banque/"+c.bankAccountId+"/rapprochement?transaction="+c.id}>Examiner en banque</Link>}
      </article>)}
      {results.truncated && <p>Meilleures propositions parmi les 101 premiers débits exacts et 201 autres débits. <Link href="/banque" className="underline">Voir tous les mouvements</Link></p>}
    </>}
  </section>;
}
