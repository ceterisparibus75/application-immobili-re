// @vitest-environment node
import {it,expect,vi,beforeEach} from "vitest";
import {prismaMock as db} from "@/test/mocks/prisma";
import {claimCollection,collectNext} from "./syndic-job";
import {browse,Pause} from "./syndic-browser";
import {decrypt} from "./encryption";
import {allowsPortalApi,allowedOrigins,acceptsUrl,matchesReference,relevant} from "./syndic-automatic";
vi.mock("./syndic-browser",()=>({browse:vi.fn(),Pause:class extends Error{}}));
vi.mock("./encryption",()=>({decrypt:vi.fn()}));
const target={buildingId:"b",societyId:"s",portalUrl:"https://myfoncia.com/",revision:"v1"};
const source={...target,secret:"test",page:1,position:0,nextAt:new Date(0)};
beforeEach(()=>{
  vi.clearAllMocks();
  db.syndicSource.findFirst.mockResolvedValue(source as never);
  db.syndicSource.updateMany.mockResolvedValue({count:1});
  vi.mocked(decrypt).mockReturnValue(JSON.stringify(target));
});
it("n’accepte que les domaines prévus et une référence entière",()=>{
  const origins=allowedOrigins(target.portalUrl);
  expect(acceptsUrl("https://my-foncia.fonciamillenium.net/",origins)).toBe(true);
  expect(allowedOrigins("https://agence.fr/")).toEqual([]);
  expect(acceptsUrl("https://myfoncia.com.exemple.fr/",origins)).toBe(false);
  expect(matchesReference("Bâtiment B / 13 BIS route de Béthune","13 bis route de Bethune")).toBe(true);
  expect(matchesReference("Bâtiment 1234567","123456")).toBe(false);
  expect(relevant("Décompte définitif")).toBe(true);
  expect(relevant("Contrat assurance")).toBe(false);
});
it("exclut un passage concurrent et un changement d’immeuble",async()=>{
  db.syndicSource.updateMany.mockResolvedValueOnce({count:0});
  expect(await collectNext()).toBeNull();
  vi.mocked(decrypt).mockReturnValue(JSON.stringify({...target,buildingId:"autre"}));
  expect(await collectNext()).toEqual({ok:false,imported:0});
  expect(browse).not.toHaveBeenCalled();
});
it("suspend après une vérification imposée sans nouvelle tentative",async()=>{
  vi.mocked(browse).mockRejectedValueOnce(new Pause("Code requis"));
  expect((await collectNext())?.ok).toBe(false);
  expect(db.syndicSource.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({resume:"paused"})}));
});
it("reprend le curseur et consigne les PDF écartés",async()=>{
  db.syndicSource.findFirst.mockResolvedValue({...source,resume:"reading",page:4,position:8} as never);
  vi.mocked(browse).mockImplementationOnce(async(_,page,position,_check,_store,save)=>{
    expect([page,position]).toEqual([4,8]);
    await save(4,9);
    return {more:true,skipped:1,seen:1};
  });
  expect((await collectNext())?.ok).toBe(true);
  expect(db.syndicSource.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
    data:expect.objectContaining({message:expect.stringContaining("1 PDF")})}));
});

const testRequest={...target,userId:"u",mode:"test" as const};
it("teste immédiatement sans avancer le curseur ni reprendre une collecte suspendue",async()=>{
  const nextAt=new Date(Date.now()+3600000);
  db.syndicSource.findFirst.mockResolvedValue({...source,resume:"paused",page:3,position:4,nextAt} as never);
  vi.mocked(browse).mockResolvedValueOnce({more:false,seen:0,skipped:0});
  const job=await claimCollection(testRequest);
  expect(job).toBeTruthy();
  expect(browse).not.toHaveBeenCalled();
  expect(await job!.execute()).toEqual({ok:true,imported:0});
  expect(vi.mocked(browse).mock.calls[0]?.[6]).toBe(true);
  const data=db.syndicSource.updateMany.mock.calls.at(-1)?.[0].data;
  expect(data).toMatchObject({nextAt,resume:"paused"});
  expect(data).not.toHaveProperty("page");
  expect(db.auditLog.create).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({entityId:job!.runId})}));
});
it("empêche une commande manuelle concurrente puis journalise une erreur sans détail privé",async()=>{
  db.syndicSource.findFirst.mockResolvedValueOnce({...source,resume:"reading",nextAt:new Date(Date.now()+60000)} as never);
  expect(await claimCollection(testRequest)).toBeNull();
  vi.mocked(browse).mockRejectedValueOnce(Error("détail confidentiel"));
  const job=await claimCollection({...testRequest,mode:"manual"});
  expect((await job!.execute()).ok).toBe(false);
  expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain("confidentiel");
  expect(db.auditLog.create).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({
    entityId:job!.runId,details:expect.objectContaining({ok:false})
  })}));
});
it("suspend un test expiré sans créer de second passage",async()=>{
  db.syndicSource.findFirst.mockResolvedValue({...source,resume:"testing"} as never);
  expect(await collectNext()).toBeNull();
  expect(db.auditLog.create).not.toHaveBeenCalled();
  expect(browse).not.toHaveBeenCalled();
  expect(db.syndicSource.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({resume:"paused"})}));
});
it("reprend les téléchargements incomplets sans perdre les originaux",async()=>{
  db.syndicSource.findFirst.mockResolvedValue({...source,page:2,position:3} as never);
  vi.mocked(browse).mockImplementationOnce(async(_a,_p,_i,_c,_s,save,_test,skip)=>{
    skip?.("Téléchargement impossible · bilan 2025");
    await save(2,4);
    return {more:false,seen:1,skipped:1};
  });
  expect((await collectNext())?.ok).toBe(false);
  expect(db.syndicSource.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{page:2,position:3}}));
});
it("réserve la connexion Powimo au portail Nord de France et à son authentification officielle",()=>{
  const origins=allowedOrigins("https://sqhndf.monespaceclient.immo/");
  expect(acceptsUrl("https://auth.monespaceclient.immo/",origins)).toBe(true);
  expect(acceptsUrl("https://autre.monespaceclient.immo/",origins)).toBe(false);
  expect(acceptsUrl("https://auth.monespaceclient.immo/",allowedOrigins("https://myfoncia.com/"))).toBe(false);
});

it("réserve les passerelles MyFoncia aux requêtes applicatives",()=>{
  const portal="https://myfoncia.com/";
  const api="https://customer-portal-gateway.prod.fonciamillenium.net/";
  expect(acceptsUrl("https://login.my-foncia.fonciamillenium.net/",allowedOrigins(portal))).toBe(true);
  expect(acceptsUrl(api,allowedOrigins(portal))).toBe(false);
  expect(allowsPortalApi(portal,api,"fetch")).toBe(true);
  expect(allowsPortalApi(portal,api,"document")).toBe(false);
  expect(allowsPortalApi(portal,api,"script")).toBe(false);
  expect(allowsPortalApi("https://sqhndf.monespaceclient.immo/",api,"xhr")).toBe(false);
});

import {confirmedNoticeLogin,checkNotices} from "./syndic-powimo";
it("compare deux identifiants extranet sans les restituer",()=>{
  const text="Réf. S.0000.1\nIdentifiant extranet : ABC000123\n";
  expect(confirmedNoticeLogin([text,text])).toBeNull();
  const first=text+"Appel de provisions S.1234.12345 01/01/2025";
  expect(confirmedNoticeLogin([first,first+"copie"])).toBeNull();
  expect(confirmedNoticeLogin([first,first.replace("01/01","01/04")])).toBe("ABC000123");
  expect(confirmedNoticeLogin([text,text+"T2"+text])).toBeNull();
  expect(checkNotices([text,text],"ABC000123")).toContain("conforme");
  expect(checkNotices([text,text],"ABC00012")).toContain("différent");
  expect(checkNotices([text,text],"autre")).not.toContain("ABC000123");
  expect(checkNotices([text,""],"ABC000123")).toContain("indisponible");
  expect(checkNotices([text,text+" "].map((s,i)=>i?s.replace("123","124"):s),"ABC000123")).toContain("différents");
});

it("conserve l’alerte sur les formats inconnus sans suspendre les autres exercices",async()=>{
  db.syndicSource.findFirst.mockResolvedValue(source as never);
  vi.mocked(browse).mockImplementationOnce(async(_a,_p,_i,_c,_s,_save,_test,skip)=>{
    skip?.("À vérifier sur MyFoncia · PDF non reconnu 2019");
    return {more:false,seen:2,skipped:1};
  });
  expect((await collectNext())?.ok).toBe(true);
  expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({
    entity:"SyndicRunResult",details:expect.objectContaining({warnings:{"À vérifier sur MyFoncia · PDF non reconnu 2019":1}})
  })}));
});
