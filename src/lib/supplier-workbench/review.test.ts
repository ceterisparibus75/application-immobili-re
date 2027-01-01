import {it,expect} from "vitest";
import {visibleGroups,exercises} from "./index";
const p={id:"1",societyId:"s",createdAt:new Date("2026-01-02"),invoiceDate:null,invoiceNumber:"TEST",supplierName:"Fictif",amountTTC:20,currency:"EUR",status:"PENDING_REVIEW",paymentStatus:"SUBMITTED"};
it("isole la société et refuse les entrées mélangées",()=>{
 expect(visibleGroups("b",[p])).toEqual([{title:"Revue suspendue",detail:"Vérifier la société active."}]);
});
it("une référence répétée et un ordre donnent un seul groupe à contrôler",()=>{
 const g=visibleGroups("s",[p,{...p,id:"2"}]);
 expect(g).toHaveLength(1);
 expect(g[0].detail).toContain("Ordre en attente");
 expect(g[0].detail).toContain("Doublon possible");
});
it("refuse un identifiant répété sans compter une seconde fois",()=>{
 expect(visibleGroups("s",[p,p])[0].title).toBe("Revue suspendue");
});
it("expose les exercices sans lire de boîte",()=>{
 const [,b,c,d]=exercises();
 expect([b.length,c.length,d.length]).toEqual([11,10,10]);
});
