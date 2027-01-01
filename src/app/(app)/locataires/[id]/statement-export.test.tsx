import React from "react";
import {it,expect,vi,afterEach} from "vitest";
import {act,fireEvent,render,screen,cleanup} from "@testing-library/react";
import {TenantAccount} from "@/app/(app)/locataires/[id]/tenant-account";
const gate=vi.hoisted(()=>vi.fn());
const confirm=vi.hoisted(()=>vi.fn());
vi.mock("@/app/(app)/locataires/[id]/statement-access",()=>({canReleaseStatement:gate,confirmStatementViewer:confirm}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
vi.mock("@/actions/tenant-mutations",()=>({}));
vi.mock("@/actions/invoice",()=>({}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();document.cookie="active-society-id=;max-age=0;path=/"});
for(const kind of ["CSV","PDF"]){
it.each(["témoin","société B","retour onglet B","refus serveur","perte réseau","bascule tardive","page cachée","double clic",...(kind==="PDF"?["bascule pendant requête","bascule pendant lecture","révocation finale","erreur PDF"]:[])])("export "+kind+" après %s",async(mode)=>{
 confirm.mockReset().mockResolvedValue(true);
 gate.mockReset().mockImplementation(async()=>{
   if(mode==="perte réseau")throw Error("hors ligne");
   if(mode==="bascule tardive")document.cookie="active-society-id=B;path=/";
   if(mode==="page cachée")fireEvent(window,new Event("pagehide"));
   return mode!=="refus serveur" && !(mode==="révocation finale" && gate.mock.calls.length>1);
 });
 const fetcher=vi.fn(async()=>{
   if(mode==="bascule pendant requête")document.cookie="active-society-id=B;path=/";
   return {ok:mode!=="erreur PDF",headers:new Headers({"content-type":"application/pdf"}),blob:async()=>{
     if(mode==="bascule pendant lecture")document.cookie="active-society-id=B;path=/";
     return new Blob(["%PDF-PIECE-SOCIETE-A"]);
   }};
 });
 vi.stubGlobal("fetch",fetcher);
 document.cookie="active-society-id=A;path=/";
 const saved:Blob[]=[];
 URL.createObjectURL=vi.fn((b:Blob)=>{saved.push(b);return "blob:exemple"});
 URL.revokeObjectURL=vi.fn();
 const clicks=vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
 render(<TenantAccount viewer={JSON.stringify(["U","GESTIONNAIRE"])} societyId="A" tenantId="T" tenantName="Entreprise A" invoices={[]} adjustments={[{
 id:"a",label:"PIECE-SOCIETE-A",amount:30,dueDate:"2026-03-01",notes:null,reference:null,periodLabel:null,
 periodStart:null,periodEnd:null,balanceAfter:null,source:"MANUAL"}]} bankFlows={[]} manualPayments={[]} bankOverpayments={[]} balance={30}/>);
 const tab=screen.getByRole("tab",{name:"Compte locataire"});
 fireEvent.mouseDown(tab,{button:0,ctrlKey:false});fireEvent.click(tab);
 const button=await screen.findByText(kind==="CSV"?"Relevé CSV":"Décompte PDF");
 if(mode==="société B"||mode==="retour onglet B")document.cookie="active-society-id=B;path=/";
 if(mode==="retour onglet B"){
  fireEvent(document,new Event("visibilitychange"));fireEvent(window,new Event("focus"));fireEvent(window,new Event("pageshow"));
 }
 await act(async()=>{fireEvent.click(button);if(mode==="double clic")fireEvent.click(button)});
 const valid=mode==="témoin"||mode==="double clic";
 if(valid)expect(confirm).toHaveBeenCalledTimes(1);
 if(valid)expect(gate).toHaveBeenCalledTimes(kind==="CSV"?1:2);
 if(valid && kind==="PDF")expect(fetcher).toHaveBeenCalledTimes(1);
 if(valid)expect(gate).toHaveBeenCalledWith("A","T",JSON.stringify(["U","GESTIONNAIRE"]),kind.toLowerCase());
 if(mode==="société B"||mode==="retour onglet B")expect(fetcher).not.toHaveBeenCalled();
 const text=await new Promise<string>(resolve=>{if(!saved.length)return resolve("");const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.readAsText(saved[0])});
 console.log(mode,document.cookie,"clics simulés",clicks.mock.calls.length,"contenu A",text.includes("PIECE-SOCIETE-A"));
 expect(clicks).toHaveBeenCalledTimes(valid?1:0);
 expect(text.includes("PIECE-SOCIETE-A")).toBe(valid);
});
}
