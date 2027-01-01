// @vitest-environment node
import {it,expect} from "vitest";
import {purchaseReview,matches,parisDay,type PurchaseRow} from "./purchases";
const item:PurchaseRow={ref:"F-001",issuer:"Étoile",amount:120,currency:"EUR",order:null,status:"VALIDATED",id:"fiche",building:"Résidence Cèdre",invoiceDay:"2026-12-01",dueDay:"2026-12-29"};
const run=(p:Partial<PurchaseRow>={})=>purchaseReview({...item,...p},"2026-12-30");
it("61 · recherche multi-termes par fournisseur, référence et résidence",()=>{
 const x=run();expect(matches(x.title+" "+x.detail,"cedre etoile F-001")).toBe(true);
 expect(matches(x.detail,"Cèdre introuvable")).toBe(false);
});
it("62 · calculer les jours à Paris au changement d’année et d’heure",()=>{
 expect(parisDay(new Date("2026-12-31T23:10Z"))).toBe("2027-01-01");
 expect(parisDay(new Date("2026-06-01T22:10Z"))).toBe("2026-06-02");
 expect(run().detail).toContain("passée de 1 j");
});
it("63 · séparer aujourd’hui, sept jours et au-delà",()=>{
 expect(run({dueDay:"2026-12-30"}).detail).toContain("aujourd’hui");
 expect(run({dueDay:"2027-01-06"}).tags).toContain("Sous sept jours");
 expect(run({dueDay:"2027-01-07"}).tags).not.toContain("Sous sept jours");
});
it("64 · isoler dates absentes, impossibles ou inversées",()=>{
 for(const dueDay of [null,"2026-11-01","2026-02-30"])expect(run({dueDay}).tags).toEqual(["Dates à vérifier"]);
});
it("65 · hiérarchiser les ordres en attente sans les proposer comme impayés",()=>{
 for(const order of ["SUBMITTED","PENDING"]){expect(run({order}).priority).toBe(0);expect(run({order}).tags).toEqual(["Ordres à contrôler"]);}
});
it("66 · différencier annulation et échec",()=>{
 expect(run({order:"FAILED"}).detail).toContain("Échec");expect(run({order:"CANCELLED"}).detail).toContain("Annulation");
});
it("67 · conserver les alertes sur rejets et archives",()=>{
 for(const status of ["REJECTED","ARCHIVED"]){expect(run({status}).tags).toEqual(["Rejetées ou archivées"]);expect(run({status,order:"PENDING"}).detail).toContain("contradictoires");}
});
it("68 · distinguer un paiement indiqué de sa preuve",()=>{
 expect(run({status:"PAID"}).tags).toEqual(["Règlement indiqué"]);expect(run({order:"CONFIRMED"}).detail).toContain("preuve à rapprocher");
});
it("69 · isoler avoirs, devises et montants absents",()=>{
 for(const x of [{amount:-1},{amount:0},{amount:null},{currency:"USD"}])expect(run(x).tags).toContain("Montants à vérifier");
});
it("70 · accès à la fiche de la ligne sans chemin externe",()=>{
 expect(run().href).toBe("/banque/factures-fournisseurs/fiche");expect(run({id:"../autre"}).href).toBeUndefined();
});
