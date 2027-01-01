import {it,expect,vi} from "vitest";
import {checkedDay, timeline, reconcile, compareRooms, forecast} from "./lease-review";
import {computeExitInvoice,type ExitInvoiceLease} from "./lease-exit-invoice";
import {distribute} from "@/components/baux/temporary";
import {revisions} from "./management-review";
vi.mock("@/lib/env",()=>({env:process.env}));
const lease:ExitInvoiceLease={id:"l",tenantId:"b",startDate:new Date("2024-01-01"),status:"EN_COURS",
 paymentFrequency:"MENSUEL",currentRentHT:900,progressiveRent:null,vatApplicable:false,vatRate:0,chargeProvisions:[],
 tenantHistories:[{tenantId:"a",startDate:new Date("2024-01-01"),endDate:new Date("2026-11-16")},
 {tenantId:"b",startDate:new Date("2026-11-16"),endDate:null}]};
it("13 et 15 restitue toutes les causes de même date",()=>{
 expect(timeline(["Palier","Révision"].map(source=>({source,value:"1",day:"2026-11-01"}))).map(r=>r.conflict)).toEqual([true,true]);
});
it("14 écart de 20 HT distinct des paiements et de l’avoir",()=>{
 expect(reconcile(900,[{totalHT:1000,totalTTC:1200,creditNotes:[{totalHT:-80,totalTTC:-96}],payments:[{amount:600}]}]))
 .toMatchObject({delta:20,unpaid:504,collected:600,credit:80});
});
it("17 et 18 conserve l’ancien loyer avant prise d’effet et prévoit les douze mois",async()=>{
 const rows=await forecast({...lease,currentRentHT:1000,rentRevisions:[{effectiveDate:new Date("2027-01-01"),previousRentHT:900,newRentHT:1000}]},new Date("2026-11-04"));
 expect(rows).toHaveLength(12);expect(rows[0].rent).toBe(900);expect(rows[2].rent).toBe(1000);
 expect(rows.reduce((n,r)=>n+r.rent,0)).toBe(11800);
});
it("18 franchise et provision ne se confondent pas",async()=>{
 const rows=await forecast({...lease,startDate:new Date("2024-01-01"),rentFreeMonths:1,chargeProvisions:[{label:"Eau",monthlyAmount:30,vatRate:0}]},new Date("2024-01-01"));
 expect(rows[0]).toMatchObject({charges:30,rent:0});
});
it("23 correction 900 vers 850",()=>expect(revisions([{ref:"eau",before:"900",after:"850"}])?.delta).toBe(-5000));
it("24 deux axes indépendants et centimes conservés",()=>{
 expect(distribute(90000,["60","40"])).toEqual([54000,36000]);
 expect(distribute(90000,["50","50"])).toEqual([45000,45000]);
 expect(distribute(10001,["50","50"])).toEqual([5001,5000]);
 expect(distribute(90000,["60","60"])).toBeNull();
});
it("25 prorata au 25, deux titulaires et deux lots",async()=>{
 const r=await computeExitInvoice(lease,new Date("2026-11-25"));
 expect(r.parts.map(p=>p.totalHT)).toEqual([450,300]);
 expect(r.parts.map(p=>distribute(p.totalHT*100,["60","40"]))).toEqual([[27000,18000],[18000,12000]]);
});
it("27 pièce absente et dégradation distinctes",()=>{
 const room={name:"Cuisine",condition:"BON",notes:null,_count:{photos:0}};
 expect(compareRooms([room,room],[{...room,condition:"DEGRADE"}]).map(v=>v.change)).toEqual(["Différence à vérifier","Comparaison incomplète"]);
});
it("dates civiles réelles uniquement",()=>{expect(checkedDay("2026-02-29")).toBeNull();expect(checkedDay("2028-02-29")).toBeTruthy();});
