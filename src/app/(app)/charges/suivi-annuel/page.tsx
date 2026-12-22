import {syndicFiles} from "@/lib/syndic-links";
import {annualEvidence} from "@/lib/charge-annual-evidence";
import {annualTarget,reminderStage} from "@/lib/charge-assistant";
import {formatDateFr} from "@/lib/paris-date";
import {Prepare,Match} from "./actions";
import {holdersForPeriod} from "@/lib/lease-state-at";
import Link from "next/link";
import {headers} from "next/headers";
import {requirePageSocietyAccess} from "@/lib/active-society";
import {prisma} from "@/lib/prisma";
import {formatCurrency} from "@/lib/utils";
import {leaseOccupancyInPeriod,REGULARIZATION_LEASE_STATUSES} from "@/actions/charge-shared";
import {reviewStates,paymentStates,isManualReview} from "@/lib/charge-year";
import {ChargeSteps} from "../_components/charge-steps";
import {Editor} from "./editor";
import {Button} from "@/components/ui/button";

export const metadata={title:"Suivi annuel des charges"};
const money=(n:number|null|undefined)=>n==null?"Non renseigné":formatCurrency(n/100);
export default async function Annual({searchParams}:{searchParams:Promise<{year?:string;buildingId?:string;filter?:string}>}) {
  const societyId=await requirePageSocietyAccess((await headers()).get("x-society-id"));
  const params=await searchParams;
  const year=/^20\d{2}$/.test(params.year??"")?Number(params.year):new Date().getFullYear()-1;
  const buildingId=typeof params.buildingId==="string"?params.buildingId:"";
  const from=new Date(year,0,1),to=new Date(year,11,31);
  const buildings=await prisma.building.findMany({where:{societyId},select:{id:true,name:true},orderBy:{name:"asc"}});
  const leases=await prisma.lease.findMany({
    where:{societyId,deletedAt:null,status:{in:[...REGULARIZATION_LEASE_STATUSES]},lot:{building:{societyId}},
      ...(buildingId?{OR:[{lot:{buildingId}},{leaseLots:{some:{lot:{buildingId,building:{societyId}}}}}]}:{})},
    select:{chargeProvisions:{select:{label:true}},id:true,tenantId:true,tenantHistories:{where:{societyId},select:{tenantId:true,startDate:true,endDate:true,tenant:{select:{companyName:true,firstName:true,lastName:true}}}},status:true,startDate:true,entryDate:true,exitDate:true,endDate:true,leaseType:true,
      lot:{select:{number:true,buildingId:true}},leaseLots:{select:{lot:{select:{buildingId:true,number:true}}}},
      tenant:{select:{companyName:true,firstName:true,lastName:true}},
      chargeYearReviews:{where:{fiscalYear:year}},
      chargeRegularizations:{where:{societyId,fiscalYear:year},select:{id:true,balance:true,isFinalized:true,details:true}}},
    orderBy:{id:"asc"}
  });
  const rows=leases.filter(l=>leaseOccupancyInPeriod(l,from,to)).map(l=>{
    const report=l.chargeRegularizations[0],review=l.chargeYearReviews[0];
    const state=report?.isFinalized?"DONE":isManualReview(report?.details)?"HOLD":report && (!review || ["READY","IMPORTED"].includes(review.status))?"DRAFT":review?.status??"OPEN";
    const occ=leaseOccupancyInPeriod(l,from,to)!;
    const names=holdersForPeriod(l,occ.start,occ.end).map(h=>{
      const t=l.tenantHistories.find(x=>x.tenantId===h.tenantId)?.tenant??(h.tenantId===l.tenantId?l.tenant:null);
      return t?.companyName||[t?.firstName,t?.lastName].join(" ").trim()||"Titulaire à vérifier";
    });
    return {l,report,review,state,names,occ};
  });
  const imported=await syndicFiles(societyId,[year]);
  const evidence=await annualEvidence(societyId,year,rows.map(({l,occ})=>({id:l.id,labels:l.chargeProvisions.map(p=>p.label),...occ})),buildings.filter(b=>!buildingId||buildingId===b.id).map(b=>b.id));
  const labels:Record<string,string>={...reviewStates,OPEN:"Non renseigné · calcul possible",DONE:"Finalisé",DRAFT:"Brouillon"};
  const pending=rows.filter(r=>!["DONE","EXTERNAL"].includes(r.state)).length;
  return <div className="space-y-5">
    <div><h1 className="text-2xl font-bold">Suivi annuel des charges</h1>
    <p className="text-sm text-muted-foreground">Vérifiez les appels existants avant de préparer un décompte. Ce suivi ne crée aucune facture et ne modifie aucun paiement.</p></div>
    <ChargeSteps active={4} buildingId={buildingId} year={year}/>
    <p className="text-sm text-muted-foreground">Contrôlez les pièces et les paiements, autorisez le calcul par bail puis ouvrez le brouillon pour le valider. Repère interne au 30 septembre {year+1}, à adapter au bail et à la clôture du syndic. Rappels dans MyGestia à 30 et 7 jours, le jour prévu et après dépassement.</p>
    <form key={[year,buildingId,params.filter].join("-")} className="flex flex-wrap gap-2 text-sm">
      <input className="w-24 rounded-md border bg-background p-2" aria-label="Exercice" name="year" type="number" min="2000" max="2099" defaultValue={year}/>
      <select className="max-w-full rounded-md border bg-background p-2" name="buildingId" aria-label="Immeuble" defaultValue={buildingId}>
        <option value="">Tous les immeubles</option>{buildings.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      <select className="rounded-md border bg-background p-2" aria-label="Traitement" name="filter" defaultValue={params.filter}>
        <option value="">Tous les traitements</option>{Object.entries(labels).map(([key,v])=><option key={key} value={key}>{v}</option>)}
      </select><Button>Afficher</Button>
    </form>
    <div className="rounded-xl border bg-card p-4 text-sm"><strong>{year} · {rows.length} baux</strong> · {pending} à traiter · {rows.filter(r=>r.state==="EXTERNAL").length} déjà régularisés hors application · {rows.filter(r=>r.review?.payment==="GAP").length} écarts à examiner
    <p className="mt-1 text-muted-foreground">Un même bail peut couvrir plusieurs lots. Un montant absent ne vaut pas zéro. Un pointage concerne la facture entière sauf précision dans la note.</p></div>
    {!rows.some(r=>!params.filter||r.state===params.filter)&&<p>Aucun bail pour cette sélection.</p>}
    {buildings.filter(b=>!buildingId||buildingId===b.id).map(b=>{
      const list=rows.filter(({l,state})=>(l.lot.buildingId===b.id||l.leaseLots.some(x=>x.lot.buildingId===b.id))&&(!params.filter||state===params.filter));
      if(!list.length)return null;
      const base="/patrimoine/immeubles/"+b.id+"/releves-tiers";
      const statements=evidence.statements.filter(s=>s.buildingId===b.id);
      const linked=imported.filter(f=>f.buildingId===b.id);
      const files=[...(evidence.buildings.get(b.id)?.files??[]),...linked.filter(f=>f.kind==="STATEMENT"&&!f.document.thirdPartyStatement).map(f=>({name:f.document.fileName,id:f.documentId}))];
      return <section key={b.id} className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/50 p-4"><h2 className="font-semibold">{b.name}</h2>
          <Link className="text-sm text-primary underline" href={`/charges/comptes-rendus?buildingId=${b.id}&year=${year}`}>Décomptes de l’immeuble</Link></div>
        <div className="grid gap-3 border-b p-4 text-sm md:grid-cols-2">
          <div><h3 className="font-semibold">Décompte du syndic · {year}</h3>
            {!statements.length&&<p>Aucun décompte enregistré pour cette période.</p>}
            {statements.map(s=><Link className="block text-primary underline" key={s.id} href={base+"/"+s.id}>{s.thirdPartyName} · {s.reference} · {formatDateFr(s.periodStart)} au {formatDateFr(s.periodEnd)} · {s.status}</Link>)}
            {files.map(f=><div key={f.id}><Link className="text-primary underline" href={"/documents?documentId="+f.id}>Pièce GED à vérifier · {f.name}</Link>{" · "}<Link className="text-primary underline" href={base+"/nouveau?type=DECOMPTE_CHARGES&source="+encodeURIComponent(f.id)}>Reprendre depuis la GED</Link></div>)}
            {linked.filter(f=>f.kind==="PROOF"||f.document.thirdPartyStatement).map(f=><Link className="block text-primary underline" key={f.documentId} href={"/documents?documentId="+f.documentId}>Pièce du syndic · {f.document.fileName}</Link>)}
            <Link className="block text-primary underline" href={"/charges/syndics?year="+year+"#immeuble-"+b.id}>Connexion et classement des pièces</Link>
            <Link className="text-primary underline" href={base+"/nouveau?type=DECOMPTE_CHARGES"}>Importer et lire le PDF du syndic</Link>
          </div>
          <div><Prepare societyId={societyId} year={year} buildingId={b.id}/>
            <p className="text-xs text-muted-foreground">Vérifiez les charges et les clés avant le calcul. Un appel de fonds ne suffit pas à justifier le montant définitif.</p>
            <Link className="text-primary underline" href={"/charges?buildingId="+b.id+"&year="+year}>Contrôler les charges</Link>
          </div>
        </div>
        <div className="divide-y">{list.map(({l,review:r,state,report,names})=>{
          const lots=new Set([l.lot,...l.leaseLots.map(x=>x.lot)].filter(x=>x.buildingId===b.id).map(x=>x.number));
          const data=evidence.leases.get(l.id)!;
          const day=annualTarget(year,r?.targetDay);
          const stage=reminderStage(day,new Date());
          const stale=!!report && !report.isFinalized && !!r && (report.details as {reviewVersion?:number}|null)?.reviewVersion!==r.version;
          return <article className="p-4" key={l.id}>
            <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
              <div><Link className="font-semibold text-primary hover:underline" href={"/baux/"+l.id}>{names.join(" puis ")}</Link>
                <p className="text-muted-foreground">Lot actuel {Array.from(lots).join(", ")} · {l.leaseType.toLowerCase().replaceAll("_"," ")}</p></div>
              <div><p className="text-xs text-muted-foreground">Provisions externes</p>{money(r?.calledCents)}</div>
              <div><p className="text-xs text-muted-foreground">Régularisation déjà émise</p>{money(r?.adjustmentCents)}</div>
              <div><p className="text-xs text-muted-foreground">Traitement</p><strong>{labels[state]}</strong></div>
              <div className={r?.payment==="GAP"?"text-destructive":""}>{r&&paymentStates[r.payment as keyof typeof paymentStates]}</div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              {state!=="DONE"&&(state!=="EXTERNAL"||r?.payment==="GAP")&&<span className={stage?"font-semibold text-warning":""}>Suivi au {day.split("-").reverse().join("/")} · {stage??"À venir"}</span>}
              {report&&<Link className="font-semibold text-primary underline" href={"/charges/comptes-rendus?buildingId="+b.id+"&year="+year+"#rapport-"+report.id}>
                {report.isFinalized?"Décompte finalisé":stale?"Brouillon à recalculer":state==="DRAFT"?"Relire et valider":"Consulter le décompte"} · {formatCurrency(report.balance)}
              </Link>}
            </div>
            <div className="mt-3 grid gap-3 text-sm lg:grid-cols-2">
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer font-medium">Bail et avenants · {data.contracts.length} document(s)</summary>
                {!data.contracts.length&&<p>Rattachez le bail à sa fiche dans la <Link href="/documents" className="underline">GED</Link>.</p>}
                {data.contracts.map(d=><div key={d.id} className="mt-2 break-words"><Link href={"/documents?documentId="+d.id} className="text-primary underline">{d.name}</Link>
                  {!d.quotes.length&&<p>Aucun extrait identifié. Lire l’original.</p>}
                  {d.quotes.map((q,i)=><blockquote className="my-2 border-l-2 pl-3" key={i}>…{q}…</blockquote>)}</div>)}
                <p className="text-xs text-muted-foreground">Extraits détectés par mots-clés. Vérifiez la clause complète et les avenants avant de répartir les charges.</p>
              </details>
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer font-medium">Provisions internes · {data.calls.length?formatCurrency(data.called)+" HT appelés · "+formatCurrency(data.paid)+" estimés réglés":"aucune ligne identifiée"}</summary>
                <p className="my-2 text-xs">Règlements estimés au prorata des appels, avoirs inclus. Le pointage bancaire porte sur toute la facture.</p>
                {data.calls.map(i=><div key={i.id} className="border-t py-2">
                  <Link href={"/facturation/"+i.id} className="text-primary underline">{i.name}</Link> · Provision {formatCurrency(i.provision)} HT
                  <p>Total {formatCurrency(i.total)} TTC · Réglé {formatCurrency(i.paid)} · Banque validée {formatCurrency(i.bank)} {i.complete?"· Paiements pointés":i.total>0?"· À contrôler":""}{i.outstanding?" · Solde ouvert":""}</p>
                  {i.match&&<Match amount={i.total} societyId={societyId} invoiceId={i.id} transactionId={i.match.id} label={i.name+" · "+formatCurrency(i.total)+" du "+i.match.day}/>}
                </div>)}
                <Link href="/banque" className="text-primary underline">Vérifier en banque</Link>
              </details>
            </div>
            {r&&<div className="mt-3 break-words rounded-lg bg-muted/40 p-3 text-sm"><strong>{r.reference}</strong><p className="whitespace-pre-line">{r.note}</p></div>}
            {isManualReview(report?.details)?<p className="mt-2 text-sm">Reconstitution historique protégée. Consulter le détail dans les décomptes.</p>:!report?.isFinalized&&
              <Editor key={[year,l.id,r?.version??0].join("-")} societyId={societyId} leaseId={l.id} year={year} review={r??null}/>}
          </article>
        })}</div>
      </section>
    })}
  </div>
}
