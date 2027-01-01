import {it,expect} from "vitest";
import {inspectClause} from "./charge-content";
import {buildRentCallLines} from "@/actions/invoice-shared";
import {classifyInvoiceLine} from "./accounting-automation";
const clause=(text:string)=>inspectClause([{text,amendment:false}],"MEUBLE","2026-01-01","Eau");
for(const text of ["Bail sans charges.","Aucune charge récupérable.","Charges non récupérables.","Charges au forfait.","Forfait de charges. Provisions sur charges."]) it("bloque le décompte après "+text,()=>{
 expect(clause(text).blocks.length).toBeGreaterThan(0);
});
it("une provision explicite reste examinable",()=>expect(clause("Provisions sur charges. Eau à la charge du locataire.").blocks).toEqual([]));
for(const label of ["Provision sur charges","Forfait de charges",""]) it("réutilise le libellé et le montant "+(label||"hors charges"),async()=>{
 const start=new Date("2026-01-01T12:00:00Z"),end=new Date("2026-01-31T12:00:00Z");
 const lease={id:"fictif",leaseType:"MEUBLE",paymentFrequency:"MENSUEL",vatRate:null,destination:null,vatApplicable:false,chargeProvisions:label?[{label,monthlyAmount:45,vatRate:0,startDate:start,endDate:null,isActive:true}]:[]};
 const result=await buildRentCallLines({lease,prorated:{paidStart:start,paidDays:31,fullPeriodRentHT:600,rentHT:600,prorataLabel:"",occupancy:{occupiedStart:start,occupiedEnd:end,occupiedDays:31,totalDays:31,factor:1}},periodStart:start,periodEnd:end,lotLabel:"Fictif",periodLabel:"Janvier",revisionsFromLease:true});
 expect(result.chargesHT).toBe(label?45:0);
 expect(result.lines).toHaveLength(label?2:1);
 if(label){
  expect(result.lines[1].label).toContain(label);
  expect(classifyInvoiceLine({label:result.lines[1].label,invoiceType:"APPEL_LOYER",lease})).toBe("CHARGES");
 }
});
it("une exception particulière ne devient pas une exclusion générale",()=>{
 expect(clause("Charges non récupérables pour le garage. Provisions sur charges. Eau à la charge du locataire.").blocks).toEqual([]);
});
it("une clause excluant les charges bloque même avec un poste nommé",()=>{
 expect(clause("Sans charges. Eau à la charge du locataire.").blocks.length).toBeGreaterThan(0);
});
