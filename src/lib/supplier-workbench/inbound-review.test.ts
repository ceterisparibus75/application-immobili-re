// @vitest-environment node
import {it,expect} from "vitest";
import {retryWindow,inboxReview,inboxHref} from "./inbound-review";
import {buildSupplierInvoicesHref} from "../supplier-invoice-url";
const policy={max:5,grace:300000,stale:600000,delay:(n:number)=>900000*2**Math.max(n-1,0)};
const file={status:"ERROR",attempts:1,senderReviewRequired:false,createdAt:new Date(0),lastAttemptAt:new Date(1000)};
const run=(x:Partial<Parameters<typeof retryWindow>[0]>={},ms=1000)=>retryWindow({...file,...x},new Date(ms),policy);
const p={name:"Essai.pdf",state:"ERROR",attempts:1,timing:run()};
it("71 · conserver erreur et contrôle administrateur sans suggérer de reprise",()=>{
 const [v]=inboxReview([{...p,timing:run({senderReviewRequired:true})}]);
 expect(v.tags).toEqual(["En erreur","Expéditeur à examiner"]);expect(v.detail).not.toContain("Essais disponibles");
});
it("72 · indiquer le solde théorique des essais",()=>{
 expect(run({attempts:4})).toMatchObject({left:1});expect(run({attempts:-1}).kind).toBe("unknown");
});
it("73 · attendre le délai initial de réception",()=>{
 const x={status:"RECEIVED",lastAttemptAt:null};expect(run(x,299999).kind).toBe("grace");expect(run(x,300000).kind).toBe("waiting");
});
it("74 · distinguer un traitement récent d’un traitement prolongé",()=>{
 expect(run({status:"PROCESSING"},600999).kind).toBe("busy");
 const [v]=inboxReview([{...p,state:"PROCESSING",timing:run({status:"PROCESSING"},601000)}]);
 expect(v.incident).toBe(true);expect(v.tags).toContain("Traitement prolongé");
});
it("75 · respecter le délai progressif entre les tentatives",()=>{
 expect(run({attempts:2})).toMatchObject({kind:"later",minutes:30});expect(run({attempts:3},3601000).kind).toBe("due");
});
it("76 · signaler la limite des essais automatiques",()=>{
 expect(run({attempts:5}).kind).toBe("limit");expect(run({attempts:6}).kind).toBe("limit");
});
it("77 · isoler les horaires incohérents",()=>{
 expect(run({lastAttemptAt:new Date(1001)}).kind).toBe("unknown");
 expect(run({status:"PROCESSING",lastAttemptAt:null}).kind).toBe("unknown");
});
it("78 · signaler des noms répétés sans supprimer de fichier",()=>{
 const x=inboxReview([p,{...p,name:" ESSAI.pdf "}]);expect(x).toHaveLength(2);expect(x.every(v=>v.tags.includes("Noms répétés"))).toBe(true);
});
it("79 · limiter le renvoi aux lignes locales",()=>{
 const x=inboxReview([{...p,anchor:"piece-recue-9"},{...p,anchor:"https://example.invalid"}]);
 expect(x[0].href).toBe("#piece-recue-9");expect(x[1].href).toBeUndefined();
});
it("80 · conserver la page des achats, la recherche et les comptes lors de la pagination de réception",()=>{
 const href=inboxHref(buildSupplierInvoicesHref({page:3,search:"A & B",bankAccountIds:["1","2"],status:"VALIDATED"}),2);
 const url=new URL(href,"https://example.invalid");expect(Object.fromEntries(url.searchParams)).toEqual({page:"3",search:"A & B",bankAccountIds:"1,2",status:"VALIDATED",inboxPage:"2"});
 expect(url.hash).toBe("#pieces-non-importees");expect(()=>inboxHref("https://example.invalid",1)).toThrow();
});
