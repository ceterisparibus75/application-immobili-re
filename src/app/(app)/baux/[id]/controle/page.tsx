import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requirePageSocietyContext } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { getLeaseById, getLeaseDocuments } from "@/actions/lease-queries";
import { getLeaseExitSummary } from "@/actions/lease-exit";
import { prisma } from "@/lib/prisma";
import { rentInForce } from "@/lib/rent-in-force";
import { computeExitInvoice } from "@/lib/lease-exit-invoice";
import { timeline, compareRooms, forecast, reconcile, euros, isoDay, checkedDay, cents } from "@/lib/lease-review";
import { DepositScenario, ControlExport, Shares, Scenarios } from "@/components/baux/temporary";
import { RoleReview, Equipment } from "@/components/baux/temporary";
import { ReceiptHistory } from "./receipt-history";

const box="rounded-xl border bg-card p-4 space-y-3";
const date=(d:Date|null)=>d?isoDay(d):"non renseignée";
type Props={params:Promise<{id:string}>;searchParams:Promise<{date?:string;sortie?:string;entree?:string;fin?:string}>};
export default async function Review({params,searchParams}:Props){
  const {id}=await params;
  const {societyId}=await requirePageSocietyContext((await headers()).get("x-society-id"),{module:"baux",permission:"read"});
  const lease=await getLeaseById(societyId,id);
  if(!lease || lease.tenant.societyId!==societyId)notFound();
  const q=await searchParams;
  const today=new Date(new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Paris"}).format(new Date()));
  const asOf=checkedDay(q.date)??today;
  const exitDay=checkedDay(q.sortie)??lease.exitDate;
  const [billing,documents,people,exit,revisions,inspections,movements]=await Promise.all([
    getOptionalSocietyActionContext(societyId,{module:"facturation",permission:"read"}),
    getOptionalSocietyActionContext(societyId,{module:"documents",permission:"read"}),
    getOptionalSocietyActionContext(societyId,{module:"locataires",permission:"read"}),
    getLeaseExitSummary(societyId,id),
    prisma.rentRevision.findMany({where:{leaseId:id,lease:{societyId,deletedAt:null}},
      orderBy:[{effectiveDate:"desc"},{id:"desc"}],
      select:{id:true,effectiveDate:true,previousRentHT:true,newRentHT:true,status:true,isValidated:true}}),
    prisma.inspection.findMany({where:{leaseId:id,lease:{societyId,deletedAt:null}},
      orderBy:[{performedAt:"desc"},{id:"desc"}],
      select:{id:true,type:true,performedAt:true,rooms:{select:{name:true,condition:true,notes:true,_count:{select:{photos:true}}}}}}),
    prisma.depositMovement.findMany({where:{leaseId:id,lease:{societyId,deletedAt:null}},
      select:{type:true,amount:true,reason:true,documentUrl:true,createdAt:true},orderBy:{createdAt:"asc"}}),
  ]);
  const [docs,tenant]=await Promise.all([
    documents?getLeaseDocuments(societyId,id):[],
    people?prisma.tenant.findFirst({where:{societyId,id:lease.tenantId,deletedAt:null},
      select:{insuranceExpiresAt:true,billingEmail:true,email:true,secondaryContacts:{select:{role:true,name:true}},
        guarantees:{where:{leaseId:id},select:{type:true,status:true,engagementEndDate:true}}}}):null,
  ]);
  const source={...lease,tenantHistories:lease.tenantHistories.filter(h=>h.societyId===societyId),
    rentRevisions:revisions.filter(r=>r.isValidated),chargeProvisions:lease.chargeProvisions.filter(p=>p.isActive)};
  const events=timeline([
    {day:date(lease.startDate),source:"Bail initial",value:euros(lease.baseRentHT)},
    ...(lease.rentFreeMonths?[{day:date(lease.entryDate??lease.startDate),source:"Franchise",value:lease.rentFreeMonths+" mois"}]:[]),
    ...lease.rentSteps.map(r=>({day:date(r.startDate),source:"Palier "+r.position,value:euros(r.rentHT)+" · "+(r.label??"")})),
    ...lease.amendments.map(a=>({day:date(a.effectiveDate),source:"Avenant "+a.amendmentNumber,value:a.newRentHT==null?a.description:euros(a.newRentHT)})),
    ...source.rentRevisions.map(r=>({day:date(r.effectiveDate),source:"Révision validée",value:euros(r.newRentHT)})),
  ]);
  const periods=await forecast(source,asOf);
  const first=periods[0];
  const calls=billing?await prisma.invoice.findMany({
    where:{leaseId:id,societyId,invoiceType:"APPEL_LOYER",status:{notIn:["ANNULEE","BROUILLON"]},
      periodStart:{gte:first.periodStart},periodEnd:{lte:first.periodEnd}},
    select:{invoiceNumber:true,totalHT:true,totalTTC:true,payments:{select:{amount:true}},
      creditNotes:{where:{societyId,invoiceType:"AVOIR",status:{notIn:["ANNULEE","BROUILLON"]}},select:{totalHT:true,totalTTC:true}}}
  }):null;
  const totals=calls && reconcile(first.rent+first.charges,calls);
  const projected=periods.reduce((n,p)=>n+cents(p.rent),0)/100;
  const leave=exitDay && exitDay>=(lease.entryDate??lease.startDate)?await computeExitInvoice(source,exitDay):null;
  const lots=lease.leaseLots.length?lease.leaseLots.map(l=>l.lot.building.name+" · "+l.lot.number):[lease.lot.number];
  const entries=inspections.filter(x=>x.type==="ENTREE"),ends=inspections.filter(x=>x.type==="SORTIE");
  const entry=entries.find(x=>x.id===q.entree)??entries[0],end=ends.find(x=>x.id===q.fin)??ends[0];
  const checks=[
    documents?(lease.leaseFileUrl || docs.some(x=>x.category==="bail")?"Bail référencé":"Bail à joindre"):"Documents non accessibles",
    !tenant?"Assurance non accessible":!tenant.insuranceExpiresAt?"Assurance à renseigner":
      (tenant.insuranceExpiresAt<today?"Assurance expirée le ":"Assurance déclarée jusqu’au ")+date(tenant.insuranceExpiresAt),
    entry?"État d’entrée du "+date(entry.performedAt):"État d’entrée à vérifier",
    !tenant?"Garanties non accessibles":tenant.guarantees.length?tenant.guarantees.map(g=>g.type+" · "+g.status+" · fin "+date(g.engagementEndDate)).join(", "):"Garantie à vérifier si prévue",
    documents && lease.signatureRequests.some(s=>s.status==="COMPLETED")?"Signature électronique terminée à rapprocher du document":"Signature à vérifier ou non accessible",
    lease.depositAmount>0 && !lease.depositReceivedAt && !movements.some(m=>m.type==="ENCAISSEMENT")?"Dépôt à vérifier":"Dépôt à rapprocher des mouvements",
  ];
  const issues=billing?await prisma.invoice.findMany({
    where:{societyId,leaseId:id,OR:[{invoiceType:"AVOIR",status:"BROUILLON"},{status:"LITIGIEUX"},
      {invoiceType:"QUITTANCE",status:{notIn:["ANNULEE","BROUILLON"]},sentAt:null}]},
    select:{invoiceNumber:true,invoiceType:true,status:true},orderBy:{id:"asc"}
  }):[];
  const pending=[
    ...issues.map(x=>(x.status==="LITIGIEUX"?"Contestation":x.invoiceType==="AVOIR"?"Avoir en brouillon":"Envoi de quittance à vérifier")+" · "+x.invoiceNumber),
    ...(lease.exitDate || lease.status==="RESILIE"?[!end?"Constat de sortie manquant":"",exit?.statement.remainingToRefund?"Restitution à examiner":""]:[]),
    ...(billing && exit?.draftInvoices.length?["Brouillons à revoir avant toute émission"]:[]),
    ...(!billing?["Facturation non accessible"]:[]),
    ...(totals && Math.abs(totals.delta)>=0.01?["Écart sur les appels à expliquer"]:[]),
    ...(movements.some(m=>m.type==="RETENUE" && !m.documentUrl)?["Justificatif de retenue à vérifier"]:[]),
    ...(!documents?[]:lease.amendments.filter(a=>!a.document).map(a=>"Pièce de l’avenant "+a.amendmentNumber+" absente ou inaccessible")),
  ].filter(Boolean);
  return <main className="mx-auto max-w-5xl space-y-5 text-sm [&_h2]:text-lg [&_h2]:font-semibold [&_input]:border [&_input]:p-1 [&_select]:border [&_select]:p-1">
    <Link href={`/baux/${id}`} className="underline">Retour au bail</Link>
    <h1 className="text-2xl font-bold">Contrôle du bail {lease.leaseNumber??"sans numéro"}</h1>
    <p>{lots.join(" • ")} · Lecture et simulations uniquement. Aucune émission.</p>
    <form className={box}>
      <div className="flex flex-wrap gap-3">
        <label>Échéance contenant le <input type="date" name="date" defaultValue={date(asOf)}/></label>
        <label>Sortie simulée <input type="date" name="sortie" min={date(lease.entryDate??lease.startDate)} defaultValue={exitDay?date(exitDay):""}/></label>
        {([["entree","Entrée",entries,entry],["fin","Sortie",ends,end]] as const).map(([name,label,list,chosen])=>
          <label key={name}>Constat · {label} <select name={name} defaultValue={chosen?.id}>{list.length?list.map((i,n)=><option key={i.id} value={i.id}>{date(i.performedAt)} · {n+1}</option>):<option value="">Absent</option>}</select></label>)}
      </div>
      <button className="rounded bg-primary px-3 py-2 text-primary-foreground">Actualiser la comparaison</button>
    </form>
    <section className={box}><h2>Pièces et remise des clés</h2>
      <p>Contrôles indicatifs issus du bail, du dossier locataire et des constats. Confirmer les exigences sur le contrat.</p>
      {checks.map(x=><p key={x}>{x}</p>)}
      <details><summary>Pièces à compléter et origine du contrôle</summary>
        {documents && !lease.leaseFileUrl && !docs.some(x=>x.category==="bail") && <p>Contrat · joindre le bail à sa fiche.</p>}
        {tenant && (!tenant.insuranceExpiresAt || tenant.insuranceExpiresAt<today) && <p>Attestation · échéance absente ou dépassée dans la fiche locataire.</p>}
        {!entry && <p>État des lieux · aucun constat d’entrée dans le bail.</p>}
        {tenant && !tenant.guarantees.length && <p>Caution · vérifier si le contrat en prévoit une avant de demander une pièce.</p>}
        {!documents && <p>Pièces contractuelles non vérifiables avec cet accès.</p>}
      </details>
      <h3 className="font-semibold">Personnes et dates connues</h3>
      <p>Titulaire actuel · {lease.tenant.displayName||lease.tenant.companyName||lease.tenant.lastName}</p>
      {source.tenantHistories.map(h=><p key={h.id}>{h.tenant.companyName||h.tenant.lastName} · du {date(h.startDate)} au {date(h.endDate)} (fin exclue)</p>)}
      {tenant && <><p>Facturation actuelle · {tenant.billingEmail||tenant.email||"non renseignée"}</p>
        {tenant.secondaryContacts.map((c,i)=><p key={i}>{c.role||"Contact sans rôle"} · {c.name} · dates non documentées</p>)}</>}
      {documents && lease.signatureRequests.map(s=><p key={s.id}>Signature · {s.signerName} · {s.status} · {date(s.signedAt??s.createdAt)}</p>)}
      <p>À contrôler avant les clés · justificatif d’assurance, signature de chaque partie, constat d’entrée et garantie selon les exigences du contrat.</p>
      <RoleReview key={societyId+id}/>
      <p>Un contact ne prouve ni occupation ni signature. Vérifier les occupants et cotitulaires dans les pièces datées.</p>
    </section>
    <section className={box}><h2>Loyer HT par échéance</h2>
      <p>Enregistré {euros(lease.currentRentHT)} · en vigueur au {date(asOf)} avant prorata {euros(rentInForce(source,asOf))} · {lease.paymentFrequency}</p>
      {events.map((e,i)=><p key={i}>{e.day} · {e.source} · {e.value} {e.day>date(asOf)?"· à venir":""} {e.conflict?"· Même date, vérifier le cumul":""}</p>)}
      <details><summary>Toutes les révisions ({revisions.length})</summary>
        {revisions.map(r=><p key={r.id}>{date(r.effectiveDate)} · {r.status} · {euros(r.previousRentHT)} → {euros(r.newRentHT)}</p>)}</details>
      <h2>Douze mois à partir du début du cycle</h2>
      <p>Montants théoriques selon les clauses connues. Une simulation de sortie ne modifie pas cette projection. Hors impayés et indices futurs inconnus.</p>
      {periods.map(p=><details key={+p.periodStart}><summary>{date(p.periodStart)} au {date(p.periodEnd)} · loyer {euros(p.rent)} · charges {euros(p.charges)}</summary>
        {p.notes.map((n,i)=><p key={i}>{n}</p>)}</details>)}
      <p>Loyers HT sur douze mois · {euros(projected)}</p><Scenarios key={date(asOf)} total={projected}/>
      <h2>Appels du premier cycle</h2>
      {totals && calls?<><p>Pièces rattachées au bail dont la période est entièrement comprise dans ce cycle, hors brouillons et annulations. Avoirs liés uniquement.</p>
        <p>{calls.map(c=>c.invoiceNumber).join(", ")||"Aucun appel identifié"}</p>
        <p>Attendu HT {euros(first.rent+first.charges)} · appelé HT {euros(totals.gross)} · avoirs HT {euros(totals.credit)} · écart HT {euros(totals.delta)}</p>
        <p>Versements affectés aux appels {euros(totals.collected)} · reste TTC sur ces appels {euros(totals.unpaid)}</p></>:<p>Facturation indisponible.</p>}
    </section>
    <section className={box}><h2>Sortie et dépôt</h2>
      {leave?<><p>Au {date(exitDay)} · dernière échéance {euros(leave.totalHT)} HT avec provisions.</p>
        {leave.parts.map((p,i)=><Shares key={date(exitDay)+i} labels={lots} total={cents(p.totalHT)}
          title={(source.tenantHistories.find(h=>h.tenantId===p.tenantId)?.tenant.lastName||"Titulaire "+(i+1))+" · "+date(p.periodStart)+" au "+date(p.periodEnd)+" · ventilation indicative HT"}/>)}</>:<p>Choisissez une sortie à partir de la date d’entrée.</p>}
      <p>Situation enregistrée indépendante de la simulation · dépôt prévu {euros(lease.depositAmount)}</p>
      {movements.map((m,i)=><p key={i}>{date(m.createdAt)} · {m.type} · {euros(m.amount)} · {m.reason} {m.type==="RETENUE"?(m.documentUrl?"· justificatif référencé":"· justificatif à vérifier"):""}</p>)}
      {exit && <p>Retenues {euros(exit.statement.totalRetentions)} · déjà versé {euros(exit.statement.refundsPaid)} · solde de sortie à restituer {euros(exit.statement.remainingToRefund)} · à recevoir {euros(exit.statement.remainingDueByTenant)}</p>}
      {exit && <DepositScenario balance={exit.statement.remainingToRefund-exit.statement.remainingDueByTenant}/>}
      <h2>Comparaison des constats</h2>
      {entry && end && entry.performedAt>end.performedAt?<p>Choisir une entrée antérieure à la sortie.</p>:compareRooms(entry?.rooms??[],end?.rooms??[]).map(r=>
        <div key={r.key}><p>{r.key} · {r.change} · {[r.left,r.right].map(room=>room?[room.condition,room.notes,room._count.photos+" photo(s)"].filter(Boolean).join(" · "):"pièce absente").join(" → ")}</p><Equipment before={r.left?.notes} after={r.right?.notes}/></div>)}
      <h2>Points ouverts, même après sortie</h2>
      {pending.map((x,i)=><p key={i}>{x}</p>)}<p>Vérifier séparément les contestations, avoirs attendus et remises sans preuve.</p>
    </section>
    {billing && <ReceiptHistory societyId={societyId} leaseId={id} tenantId={lease.tenantId}/>}
    <ControlExport key={date(asOf)} day={date(today)} rows={["Bail "+(lease.leaseNumber??id),lots.join(", "),...checks,...pending,
      ...(documents?docs.map(d=>"Pièce accessible · "+d.fileName):[]),
      "Loyers théoriques sur 12 mois depuis le "+date(first.periodStart)+" · "+euros(projected),
      ...(totals?["Écart HT sur le premier cycle · "+euros(totals.delta)]:[])]}/>
  </main>;
}
