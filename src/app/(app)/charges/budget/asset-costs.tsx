import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { parisMidnight } from "@/lib/accounting-dates";
import { distributeCents } from "@/lib/charge-allocation";
import { formatCurrency as eur } from "@/lib/utils";
import { buildingTotals, lotAllocationRate, chargeAmountForPeriod, regularizationChargesQuery } from "@/actions/charge-shared";
import type { BuildingBudgetRow } from "@/actions/charge-budget";
import type { TenantChargeRow } from "@/actions/charge-tenant-detail";

export async function AssetCosts({societyId,building,lotId,year,tenants}:{
  societyId:string; building:BuildingBudgetRow; lotId:string; year:number; tenants:TenantChargeRow[]|null;
}) {
  const {buildingId}=building;
  const from=parisMidnight(year,1,1), to=parisMidnight(year,12,31);
  const [lots,charges]=await Promise.all([
    prisma.lot.findMany({where:{buildingId,building:{societyId}},select:{id:true,area:true,commonShares:true},orderBy:{id:"asc"}}),
    regularizationChargesQuery(societyId,buildingId,from,to),
  ]);
  const focused=building.lots.find(l=>l.id===lotId);
  const index=lots.findIndex(l=>l.id===lotId);
  const totals=buildingTotals(lots);
  let missing=0;
  const lines=charges.flatMap(c=>{
    const expense=chargeAmountForPeriod(c,from,to);
    if(!expense) return [];
    let amount=toCents(expense);
    if(focused) {
      const explicit=["COMPTEUR","PERSONNALISE"].includes(c.category.allocationMethod);
      const weights=lots.map(l=>lotAllocationRate(c.category,l,totals));
      if(index<0 || (explicit&&!c.category.allocationKeys[0]?.entries.length) ||
        Math.abs(weights.reduce((a,b)=>a+b,0)-1)>0.00001) {
        missing++;
        return [];
      }
      amount=toCents(distributeCents(expense,weights)[index]);
    }
    return amount?[{id:c.id,label:c.description,amount,paid:c.isPaid}]:[];
  });
  const billed=lines.reduce((n,r)=>n+r.amount,0);
  const settled=lines.reduce((n,r)=>n+(r.paid?r.amount:0),0);
  const recoverable=toCents(focused?.amount??building.actualCharges);
  const ambiguous=!!focused && (building.unallocated!==0 || missing>0);
  const relevant=tenants?.filter(t=>!focused||focused.leaseIds.includes(t.leaseId));
  const available=relevant?.filter(t=>!t.secondaryBuilding);
  const shared=!!focused && (ambiguous || available?.some(t=>t.multiBuilding ||
    building.lots.some(l=>l.id!==lotId&&l.leaseIds.includes(t.leaseId))));
  const paid=available?.reduce((n,t)=>n+toCents(t.paidProvisions),0);
  const called=focused?available?.reduce((n,t)=>n+toCents(t.totalProvisions),0):toCents(building.totalProvisions);
  const atLease=shared||relevant?.some(t=>t.secondaryBuilding || t.multiBuilding);
  return <section className="space-y-3 rounded-xl border bg-card p-5 text-sm" id="cout">
    <h2 className="text-lg font-semibold">{focused?"Lot "+focused.number:building.buildingName} · coût annuel {year}</h2>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {[["Dépenses de la période",eur(billed/100)],["Dont réglées au fournisseur",eur(settled/100)],
        ["Imputable aux locataires",eur(recoverable/100)],["Provisions encaissées",atLease?"Voir les baux":paid==null?"Indisponible":eur(paid/100)],
        ["Solde avant facturation",atLease?"Voir les baux":called==null?"Indisponible":eur((recoverable-called)/100)],
        ["Coût propriétaire estimé",ambiguous?"À vérifier":eur((billed-recoverable)/100)]].map(([label,v])=>
        <div className="rounded-lg bg-muted/50 p-3" key={label}><p className="text-muted-foreground">{label}</p>
          <strong className="text-lg tabular-nums">{v}</strong></div>)}
    </div>
    <p className="text-muted-foreground">Dépenses au prorata des jours couverts et des clés de répartition. Le coût propriétaire déduit la part imputable, même si elle reste à encaisser. Le solde déduit les provisions appelées et peut inclure des factures déjà émises.</p>
    {atLease && <p>Les provisions des baux partagés sont présentées au niveau du bail pour éviter de les compter plusieurs fois.</p>}
    {ambiguous && <p className="text-warning">Vue partielle · {missing} poste(s) sans clé exploitable. Vérifiez aussi les décomptes sans détail par lot.</p>}
    <details><summary className="cursor-pointer text-primary">Détail des dépenses ({lines.length})</summary>
      {lines.map(l=><Link className="flex items-center justify-between gap-3 border-t py-2 hover:underline" key={l.id} href={"/charges/"+l.id}>
        <span>{l.label} · {l.paid?"Réglée":"Non réglée"}</span><strong className="whitespace-nowrap">{eur(l.amount/100)}</strong></Link>)}
    </details>
  </section>;
}
