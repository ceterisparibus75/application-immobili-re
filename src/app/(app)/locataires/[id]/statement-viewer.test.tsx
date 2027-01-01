import React from "react";
import {it,expect,vi,afterEach} from "vitest";
import {act,fireEvent,render,screen,cleanup} from "@testing-library/react";
import {TenantAccount} from "@/app/(app)/locataires/[id]/tenant-account";
import {prismaMock as db} from "@/test/mocks/prisma";
const s=vi.hoisted(()=>({user:"U"}));
vi.mock("@/lib/auth-session",()=>({getFullSession:async()=>({user:{id:s.user}})}));
vi.mock("next/headers",()=>({cookies:async()=>({get:()=>({value:document.cookie.split("=")[1]})})}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
vi.mock("@/actions/tenant-mutations",()=>({}));
vi.mock("@/actions/invoice",()=>({}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();document.cookie="active-society-id=;max-age=0;path=/"});
for(const kind of ["CSV","PDF"]){
 it.each(["compte remplacé","compte remplacé avec retour","bascule B sans retour","lecture retirée","témoin"])("fiche "+kind+" %s",async(mode)=>{
  const change=(v:string)=>{document.cookie="active-society-id="+v+";path=/"};
  change("A");s.user="U";
  let allowed=true;
  const started=Promise.withResolvers<void>(), finish=Promise.withResolvers<void>();
  db.society.findUnique.mockResolvedValue(null);
  db.userSociety.findUnique.mockImplementation(()=>Promise.resolve({role:"COMPTABLE",modulePermissions:{locataires:allowed?["read"]:[]}}) as never);
  let reads=0;
  db.tenant.findFirst.mockImplementation(()=>(async()=>{
    if(++reads===(kind==="CSV"?1:2)){started.resolve();await finish.promise}
    return {id:"T"};
  })() as never);
  const fetcher=vi.fn(async()=>{
    return {ok:true,headers:new Headers({"content-type":"application/pdf"}),blob:async()=>new Blob(["%PDF-FICTIF-A"])}});
  vi.stubGlobal("fetch",fetcher);
  URL.createObjectURL=vi.fn(()=>"blob:exemple");
  URL.revokeObjectURL=vi.fn();
  const clicks=vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
  render(<TenantAccount societyId="A" tenantId="T" viewer={JSON.stringify(["U","COMPTABLE"])} tenantName="Entreprise A" invoices={[]} adjustments={[]} bankFlows={[]} manualPayments={[]} bankOverpayments={[]} balance={0}/>);
  const tab=screen.getByRole("tab",{name:"Compte locataire"});
  fireEvent.mouseDown(tab,{button:0,ctrlKey:false});fireEvent.click(tab);
  const button=await screen.findByText(kind==="CSV"?"Relevé CSV":"Décompte PDF");
  await act(async()=>{fireEvent.click(button);await started.promise});
  if(mode.startsWith("compte"))s.user="V";
  if(mode==="compte remplacé avec retour"){
   fireEvent(window,new Event("pagehide"));
   fireEvent(window,new Event("pageshow"));
  }
  if(mode==="bascule B sans retour")change("B");
  if(mode==="lecture retirée")allowed=false;
  await act(async()=>{finish.resolve()});
  const first=clicks.mock.calls.length;
  const blobs=vi.mocked(URL.createObjectURL).mock.calls.length;
  if(mode!=="témoin")await act(async()=>{fireEvent.click(button)});
  console.log(kind,mode,"compte actif",s.user,"clics tardifs",first,"URL créées",blobs,"clics supplémentaires",clicks.mock.calls.length-first);
  expect(clicks.mock.calls.length-first).toBe(0);
  expect(first).toBe(mode==="témoin"?1:0);
  expect(blobs).toBe(mode==="témoin"?1:0);
 },5000);
}
