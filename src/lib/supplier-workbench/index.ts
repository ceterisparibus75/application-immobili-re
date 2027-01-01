import { recoveryBatches } from "../supplier-recovery-batches";
import type { RecoveryItem } from "../supplier-recovery-plan";
import { recipientReview, type RecipientEvidence } from "../supplier-recipient-review";
import { analyser, etat } from "./1/suivi.mjs";
import * as one from "./1/exemples.mjs";
import { revue } from "./2/revue.mjs";
import * as two from "./2/exemples.mjs";
import { suivi } from "./3/suivi.mjs";
import * as three from "./3/exemples.mjs";
import { diagnostic } from "./4/diagnostic.mjs";
import * as four from "./4/exemples.mjs";

type Purchase = {currency:string;id:string; societyId:string; invoiceNumber:string|null; supplierName:string|null;
  createdAt:Date; invoiceDate:Date|null; amountTTC:number|null; paymentStatus:string|null;status:string};
export type Note={title:string; detail:string};
export function visibleGroups(active:string, rows:Purchase[]):Note[] {
  if(!active || rows.some(r=>r.societyId!==active)) return [{title:"Revue suspendue",detail:"Vérifier la société active."}];
  const refs=new Map(rows.map(r=>[r.id,r.invoiceNumber || "Sans référence"]));
  try {
    const inventory:RecoveryItem[]=rows.map(r=>({
      society:active,id:r.id,billedTo:null,kind:"invoice",issuer:r.supplierName?.trim()||null,
      reference:r.invoiceNumber?.trim()||null, date:r.invoiceDate?.toISOString().slice(0,10)??null,
      cents:r.amountTTC==null?null:Math.round(r.amountTTC*100),currency:r.currency,sha256:null,
      source:"candidate",settlement:["PENDING","SUBMITTED"].includes(r.paymentStatus??"")?"pending_order":
        r.status==="PAID"||r.paymentStatus==="CONFIRMED"?"recorded":"unknown"
    }));
    // A single already-authorized company page, no cross-company history or saved snapshot.
    const plan=recoveryBatches({client:active,society:active,canReview:true},{
      client:active,limit:10,cutoff:"1970-01-01T00:00:00.000Z",inventory,
      arrivals:rows.map(r=>({id:r.id,received:r.createdAt.toISOString(),separate:r.status==="REJECTED"}))
    });
    return plan.groups.map(g=>({title:g.ids.map(id=>refs.get(id)).join(" · "),
      detail:[g.ids.length>1?"Doublon possible, comparer les originaux":"",...g.flags].filter(Boolean).join(" · ") || "Contrôle manuel"}));
  } catch {return [{title:"Revue suspendue",detail:"Inventaire à vérifier."}]}
}

// Historical readers may infer an identifier from a name. Never treat it as observed.
export function recipientWarnings(config:Parameters<typeof recipientReview>[0],
  rights:Parameters<typeof recipientReview>[1], files:RecipientEvidence[],known:RecoveryItem[]) {
  const result=recipientReview(config,rights,files,known);
  return new Map(result.review.map(x=>[x.id,x.reasons.join(" · ")]));
}
export function exercises():Note[][] {
  const r=analyser(one.scope,one.jeux);
  return [
    [{title:etat(one.r).statut,detail:r.originaux+" originaux · "+r.copies+" copies"} ,
      ...r.lignes.map((x:{numero:string|null;preuves:number;motifs:string[]})=>({title:x.numero??"À identifier",detail:x.preuves+" trace(s) · "+x.motifs.join(" · ")}))],
    revue(two.scope,two.pieces,two.banque).map((x:{ref:string;ecart:number|null;motifs:string[]})=>({title:x.ref,detail:[x.ecart===null?"Écart indéterminé":"Écart "+(x.ecart/100).toLocaleString("fr-FR")+" €",...x.motifs].join(" · ")})),
    suivi(three.scope,three.demandes,three.reponses,three.date(8)).map((x:{ref:string;statut:string;manquants:string[];motifs:string[]})=>({title:x.ref,detail:[x.statut,...x.manquants,...x.motifs].join(" · ")})),
    four.cas.map(([label,change])=>{const d=diagnostic({...four.base,...Object(change)});return {title:String(label),detail:[d.etat,...d.blocages,...d.reserves].join(" · ")}})
  ];
}
