import { it,expect } from "vitest";
import { classify,expenseAlerts,scoreDebit,suggestAsset } from "./charge-control";
const date=new Date("2025-12-17");
const c={id:"a",buildingId:"lens",amount:3467.88,description:"Appel de provisions",supplierName:"Syndic",
  date,periodStart:new Date("2026-01-01"),invoiceUrl:null,extraInvoiceUrls:[],isPaid:true,supplierInvoice:null};
it("distingue un total et son poste, un règlement et un rapprochement",()=>{
  const flags=expenseAlerts([c,{...c,id:"b",amount:2502.66}],new Set(["b"]));
  expect(flags[0].flags).toEqual(["Total et poste à comparer","Justificatif manquant","Réglée sans rapprochement"]);
  expect(flags[1].flags).not.toContain("Réglée sans rapprochement");
  expect(flags[1].peer).toBe("a");
});
it("écarte les postes du même original et les autres immeubles",()=>{
  const a={...c,invoiceUrl:"/documents?documentId=a"};
  expect(expenseAlerts([a,{...a,id:"b"},{...c,id:"d",buildingId:"rouen"}],new Set()).every(r=>!r.peer)).toBe(true);
  expect(expenseAlerts([a,{...c,id:"b"}],new Set())[0].flags).toContain("Doublon possible");
});
it.each([["Solde antérieur","previous"],["Fonds travaux ALUR","fund"],["Régularisation","adjustment"],
  ["Charges courantes","ordinary"],["Travaux","works"],["Frais de relance","fee"]])("reconnaît %s", (text,k)=>expect(classify(text)).toBe(k));
it("reconnaît une référence et une habitude sans autoriser un écart de montant",()=>{
  const t={amount:-3009.62,label:"VIR SEPA SDC Bureaux Bollaert S.7071.00001",reference:null,transactionDate:new Date("2026-01-13")};
  const match=scoreDebit({...c,reference:"S.7071.00001"},t,["VIR Bureaux Bollaert"]);
  expect(match.exact).toBe(false);
  expect(match.reasons).toContain("Référence identique");
  expect(match.reasons).toContain("Habitude de règlement");
  expect(scoreDebit(c,{...t,amount:-3467.87},[]).exact).toBe(false);
});
it("ne choisit pas entre deux immeubles homonymes",()=>{
  const b={id:"a",name:"Bureaux Bollaert",addressLine1:"13 bis route de Béthune"};
  expect(suggestAsset("13 bis route de Bethune 62300 Lens",[b])).toBe("a");
  expect(suggestAsset("Bureaux Bollaert",[b,{...b,id:"z"}])).toBe("");
});
