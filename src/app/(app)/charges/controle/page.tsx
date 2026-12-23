import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { getParisDateParts } from "@/lib/paris-date";
import { parisMidnight } from "@/lib/accounting-dates";
import { expenseAlerts, scoreDebit } from "@/lib/charge-control";
import { linkedExpenses } from "@/lib/charge-bank-links";
import { getChargeRegularizations } from "@/actions/charge-queries";
import { getChargeBudgetSummary } from "@/actions/charge-budget";
import { formatCurrency as eur } from "@/lib/utils";
import { ChargeSteps } from "../_components/charge-steps";
import { Issues, type Issue } from "./issues";

export const metadata={title:"Contrôle des charges"};
type Filters={year?:string;month?:string;buildingId?:string};

export default async function Control({searchParams}:{searchParams:Promise<Filters>}) {
  const societyId=await requirePageSocietyAccess((await headers()).get("x-society-id"));
  if(!societyId) redirect("/societes");
  const filters=await searchParams;
  const today=getParisDateParts(new Date());
  const year=/^20\d\d$/.test(filters.year??"")?Number(filters.year):today.year;
  const month=/^([1-9]|1[012])$/.test(filters.month??"")?Number(filters.month):0;
  const range={gte:parisMidnight(year,month||1,1),lt:month?parisMidnight(year,month+1,1):parisMidnight(year+1,1,1)};
  const buildings=await prisma.building.findMany({where:{societyId},select:{id:true,name:true},orderBy:{name:"asc"}});
  const buildingId=buildings.find(b=>b.id===filters.buildingId)?.id;
  const canBank=await getOptionalSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "read" });
  const [rows,bank,reports,budget]=await Promise.all([
    prisma.charge.findMany({where:{societyId,buildingId,periodStart:range,building:{societyId}},
      select:{id:true,buildingId:true,building:{select:{name:true}},date:true,periodStart:true,description:true,
        amount:true,supplierName:true,invoiceUrl:true,extraInvoiceUrls:true,isPaid:true,bankTransactionId:true,
        supplierInvoice:{where:{societyId},select:{id:true,bankJournalEntryId:true}}},
      orderBy:[{periodStart:"desc"},{id:"asc"}]}),
    canBank&&!buildingId?prisma.bankTransaction.findMany({
      where:{bankAccount:{societyId},transactionDate:range,isReconciled:false,amount:{lt:0},matchedCharges:{none:{}},
        reconciliations:{none:{}},OR:[{journalEntryId:null},{journalEntry:{societyId,documentId:null}}]},
      select:{id:true,bankAccountId:true,amount:true,label:true,reference:true,transactionDate:true,bankAccount:{select:{bankName:true}}},
      orderBy:{transactionDate:"desc"},
    }):[],
    getChargeRegularizations(societyId,buildingId,year),
    getChargeBudgetSummary(societyId,year,buildingId),
  ]);
  const linked=await linkedExpenses(societyId,rows);
  const alerts=expenseAlerts(rows,linked);
  const issues:Issue[]=[];
  const candidateIndex=new Map<string,typeof bank>();
  for (const t of bank) {
    for(const word of new Set(t.label.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>=5))){
      const list=candidateIndex.get(word)??[];
      list.push(t);
      candidateIndex.set(word,list);
    }
  }
  rows.forEach((c,i)=>{
    const {flags,peer}=alerts[i];
    if(!flags.length) return;
    if(!linked.has(c.id)&&!c.isPaid) {
      const probe=(c.supplierName??"").toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>=5);
      const partial=probe.flatMap(w=>candidateIndex.get(w)??[]).find(t=>-t.amount<c.amount &&
        Math.abs(t.transactionDate.getTime()-c.date.getTime())<=45*86400000 && scoreDebit(c,t,[]).score>=17);
      if(partial) flags.push("Paiement partiel possible · reste indicatif "+eur(c.amount+partial.amount));
    }
    issues.push({id:c.id,section:"Dépenses",title:c.description,amount:c.amount,detail:c.building.name,
      date:c.date,flags,href:"/charges/"+c.id,peer,action:peer?"Comparer":canBank&&!linked.has(c.id)?"Vérifier en banque":"Ouvrir"});
  });
  const chargeCount=issues.length;
  for (const t of bank) issues.push({id:t.id,title:t.label,date:t.transactionDate,amount:t.amount,
    section:"Banque",detail:t.bankAccount.bankName,flags:["Débit non rapproché · pièce à rechercher"],
    href:"/banque/"+t.bankAccountId+"/rapprochement?transaction="+t.id,action:"Rapprocher"});
  let outstanding=0;
  for(const r of reports){
    if (r.balance<=0) continue;
    const docs=r.lease.invoices.filter(i=>i.invoiceType==="REGULARISATION_CHARGES" &&
      i.periodStart?.getTime()===r.periodStart.getTime() && i.periodEnd?.getTime()===r.periodEnd.getTime());
    if(docs.length && docs.every(i=>i.status!=="BROUILLON")) continue;
    const draft=docs.find(i=>i.status==="BROUILLON");
    if (r.isFinalized && !docs.length) outstanding+=Math.round(r.balance*100);
    issues.push({id:r.id,title:"Lot "+r.lease.lot.number+" · "+r.lease.lot.building.name,amount:r.balance,
      detail:"Décompte annuel "+year,date:r.periodEnd,section:"Refacturation",
      flags:[draft?"Facture en brouillon":r.isFinalized?"Complément à facturer":"Décompte à finaliser"],
      action:draft?"Voir la facture":"Voir le décompte",
      href:draft?"/facturation/"+draft.id:"/charges/comptes-rendus?year="+year+"&buildingId="+(buildingId??r.lease.lot.building.id)});
  }
  // Un décompte peut manquer entièrement, ou ne couvrir qu'une partie des baux.
  for(const b of budget.data?.buildings ?? []) {
    const active=new Set(b.lots.filter(l=>l.amount>0).flatMap(l=>l.leaseIds));
    const covered=new Set(reports.map(r=>r.leaseId));
    if(b.actualCharges>0 && [...active].some(id=>!covered.has(id))) {
      issues.push({id:b.buildingId,title:b.buildingName,amount:b.actualCharges,date:parisMidnight(year,12,31),
        detail:"Total imputable de l’immeuble avant provisions",section:"Refacturation",flags:["Décompte manquant à vérifier"],
        href:"/charges/comptes-rendus?year="+year+"&buildingId="+b.buildingId,action:"Préparer les décomptes"});
    }
  }
  const potential=budget.data?.totals.actualCharges;
  const select="rounded-md border bg-background h-10 px-3 text-sm max-w-full";
  return <main className="space-y-5">
    <h1 className="text-2xl font-bold">Contrôle des charges</h1>
    <ChargeSteps active={3} buildingId={buildingId} year={year}/>
    <form className="flex items-end flex-wrap gap-3 text-sm">
      <label className="grid gap-1">Exercice<input name="year" type="number" defaultValue={year} min={2000} max={2099} className={select}/></label>
      <label className="grid gap-1">Période<select name="month" defaultValue={month} className={select}><option value={0}>Année entière</option>
        {Array.from({length:12},(_,i)=><option value={i+1} key={i}>{new Date(2026,i,15).toLocaleString("fr-FR",{month:"long"})}</option>)}</select></label>
      <label className="grid gap-1 min-w-0">Immeuble<select name="buildingId" defaultValue={buildingId??""} className={select}><option value="">Tous les immeubles</option>
        {buildings.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <button className="rounded-md px-4 h-10 bg-primary text-primary-foreground">Afficher</button>
      <Link className="underline py-2" href={"/charges/controle?year="+today.year+"&month="+today.month}>Mois en cours</Link>
    </form>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[["Dépenses à vérifier",chargeCount+" / "+rows.length],["Sans justificatif",alerts.filter(a=>a.flags.includes("Justificatif manquant")).length],
        ["Imputable aux locataires · "+year,potential==null?"Indisponible":eur(potential)],
        ["Décomptes finalisés sans facture · "+year,eur(outstanding/100)]].map(([label,v])=>
        <div key={label} className="rounded-xl border bg-card p-4"><p className="text-sm text-muted-foreground">{label}</p>
          <strong className="block text-xl mt-1 tabular-nums">{v}</strong></div>)}
    </div>
    <p className="text-sm text-muted-foreground">Les dépenses suivent le début de la période couverte, les débits leur date bancaire. Les décomptes restent annuels, tous lots du bail compris. Les alertes ne modifient aucun solde.
      {buildingId && " Les débits sans immeuble sont visibles dans « Tous les immeubles »."}{" "}
      <Link className="underline text-primary" href={"/charges/budget?year="+year+(buildingId?"&buildingId="+buildingId:"")}>Contrôler les lots et les provisions</Link>
    </p>
    <Issues key={[year,month,buildingId].join("-")} issues={issues}/>
  </main>;
}
