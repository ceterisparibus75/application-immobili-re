import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {InsuranceUploadForm} from "./insurance-upload-form";
import {expiryLabel,fileIssue} from "./receipt";
import Page from "./page";
const fx=vi.hoisted(()=>({refresh:vi.fn(),list:vi.fn(),fetch:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:fx.refresh}),redirect:()=>{throw Error("redirect");}}));
vi.mock("@/lib/portal-auth",()=>({requirePortalAuth:async()=>({})}));
vi.mock("@/lib/portal-tenant",()=>({resolvePortalTenant:async()=>({tenantId:"T",societyId:"A"})}));
vi.mock("@/lib/prisma",()=>({prisma:{tenant:{findMany:fx.list}}}));
const future=new Date(Date.now()+60*86400000).toISOString().slice(0,10);
const expiry=future+"T00:00:00.000Z";
const response=(body:unknown,status=200)=>({ok:status===200,status,json:async()=>body});
const pdf=()=>new File(["%PDF-fictif"],"test.pdf",{type:"application/pdf"});
const file=()=>screen.getByLabelText("PDF de l’attestation");
const pick=(f=pdf())=>fireEvent.change(file(),{target:{files:[f]}});
const date=()=>screen.getByLabelText(/Date d’échéance/);
const setDate=(v=future)=>fireEvent.change(date(),{target:{value:v}});
const click=(name:RegExp)=>fireEvent.click(screen.getByRole("button",{name}));
function setup(){render(<InsuranceUploadForm previous={future}/>);pick();setDate();click(/Vérifier le dépôt/);}
beforeEach(()=>{vi.clearAllMocks();vi.stubGlobal("fetch",fx.fetch.mockReset());});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it("11 conserve l’échéance du jour jusqu’à minuit à Paris",()=>{
  const d=new Date("2028-07-01T00:00:00Z");
  expect(expiryLabel(d,new Date("2028-07-01T21:59:59Z"))).toContain("aujourd’hui");
  expect(expiryLabel(d,new Date("2028-07-01T22:00:00Z"))).toContain("Échue");
  expect(expiryLabel(d,new Date("2028-06-29T22:00:00Z"))).toContain("1 j");
});
it("12 distingue pièce manquante et absence de dépôt daté",async()=>{
  fx.list.mockResolvedValueOnce([{insuranceUploadedAt:new Date(),insuranceStoragePath:null}]).mockResolvedValueOnce([{}]);
  render(await Page());expect(screen.getByText(/pièce n’est pas disponible/)).toBeTruthy();
  expect(fx.list.mock.calls[0][0].where).toEqual({id:"T",societyId:"A"});
  cleanup();render(await Page());expect(screen.getByText(/Aucun dépôt daté/)).toBeTruthy();
});
it("13 propose un bouton de sélection accessible au clavier",()=>{
  render(<InsuranceUploadForm/>);const open=vi.spyOn(file(),"click");click(/Choisir le PDF/);expect(open).toHaveBeenCalledOnce();
});
it("14 refuse fichier vide, incohérent et trop grand, accepte exactement 10 Mo",()=>{
  expect(fileIssue(new File([],"x.pdf",{type:"application/pdf"}))).toContain("vide");
  expect(fileIssue(new File(["x"],"x.jpg",{type:"application/pdf"}))).toContain("extension");
  const f=pdf();Object.defineProperty(f,"size",{value:10485760,configurable:true});expect(fileIssue(f)).toBe("");
  Object.defineProperty(f,"size",{value:10485761});expect(fileIssue(f)).toContain("10 Mo");
});
it("15 oublie date et ancien fichier après retrait ou remplacement invalide",()=>{
  setup();click(/Retirer/);pick();expect(date()).toHaveValue("");setDate();pick(new File([],"vide.pdf"));
  expect(screen.queryByText(/test.pdf/)).toBeNull();expect(date()).toHaveValue("");
});
it("16 bloque une date passée ou trop éloignée avant envoi",()=>{
  render(<InsuranceUploadForm/>);pick();setDate("2000-01-01");expect(screen.getByText(/déjà échue/)).toBeTruthy();
  setDate("2099-12-31");expect(screen.getByText(/plus de 3 ans/)).toBeTruthy();
  expect(screen.getByRole("button",{name:/Vérifier le dépôt/})).toBeDisabled();
});
it("17 signale une échéance non prolongée sans transmettre avant accord",()=>{
  setup();expect(screen.getByText(/ne prolonge pas/)).toBeTruthy();expect(fx.fetch).not.toHaveBeenCalled();
  setDate("");expect(screen.queryByText(/Confirmer le dépôt/)).toBeNull();
});
it("18 empêche le double envoi et rend la main après refus",async()=>{
  let done!:(v:unknown)=>void;fx.fetch.mockReturnValue(new Promise(resolve=>{done=resolve;}));
  setup();click(/Confirmer/);fireEvent.submit(date().closest("form")!);expect(fx.fetch).toHaveBeenCalledOnce();
  expect(date()).toBeDisabled();done(response({},400));await screen.findByText(/Dépôt refusé/);expect(date()).toHaveValue(future);
});
it("19 ne confirme ni erreur réseau ni accusé incomplet ou incohérent",async()=>{
  for(const send of [()=>Promise.reject(Error()),()=>response({}),()=>response({success:true,expiresAt:"autre"}),()=>response({},500)]){
    fx.fetch.mockImplementationOnce(send);setup();click(/Confirmer/);await screen.findByText(/Dépôt non confirmé/);
    expect(screen.queryByRole("button")).toBeNull();expect(fx.refresh).not.toHaveBeenCalled();cleanup();
  }
});
it("20 affiche la date du dépôt confirmé et relit le dossier",async()=>{
  fx.fetch.mockResolvedValue(response({success:true,expiresAt:expiry}));setup();click(/Confirmer/);
  expect((await screen.findByText(/Attestation déposée/)).textContent).toContain(future.split("-").reverse().join("/"));
  expect(fx.refresh).toHaveBeenCalledOnce();expect(fx.fetch.mock.calls[0][1].body.get("expiresAt")).toBe(future);
});
it("une attente de 45 secondes impose la vérification sans nouvel envoi",async()=>{
  const {act}=await import("@testing-library/react");
  vi.useFakeTimers();
  try{
    fx.fetch.mockImplementation((_url,{signal})=>new Promise((_,reject)=>{
      signal.addEventListener("abort",()=>reject(Error("réponse absente")));
    }));
    setup();click(/Confirmer/);
    await act(async()=>{await vi.advanceTimersByTimeAsync(45000);});
    expect(screen.getByText(/Dépôt non confirmé/)).toBeTruthy();
    expect(fx.fetch).toHaveBeenCalledOnce();
  }finally{vi.useRealTimers();}
});
it.each([401,403])("signale un accès à revérifier après refus %i",async status=>{
  fx.fetch.mockResolvedValue(response({},status));setup();click(/Confirmer/);
  await screen.findByText(/Accès non confirmé/);
  expect(fx.refresh).not.toHaveBeenCalled();
});
