import {it,expect,vi} from "vitest";
import {mockAuthSession} from "@/test/helpers";
import {prismaMock} from "@/test/mocks/prisma";
import {UserRole} from "@/generated/prisma/client";
import {assignEvidence,savePortal,importSyndic} from "./syndic";
import {archiveChargeOriginal} from "@/lib/charge-original";
vi.mock("@/lib/env",()=>({env:{ENCRYPTION_KEY:Buffer.alloc(32).toString("base64")}}));
vi.mock("@/lib/charge-original",()=>({archiveChargeOriginal:vi.fn(),archiveSyndicPdf:vi.fn()}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));

it("n’autorise pas un gestionnaire à configurer les accès",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  expect((await savePortal("society-1",{buildingId:"b",revision:"",provider:"citya",url:""})).error).toBeTruthy();
  expect(prismaMock.building.findFirst).not.toHaveBeenCalled();
});
it("refuse un classement concurrent et filtre sur la société et la version",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.syndicEvidence.updateMany.mockResolvedValue({count:0});
  const result=await assignEvidence("society-1",{buildingId:"b",documentId:"d",version:2,kind:"CALL",fiscalYear:2025});
  expect(result.error).toContain("modifiée");
  expect(prismaMock.syndicEvidence.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    where:expect.objectContaining({buildingId:"b",documentId:"d",societyId:"society-1",version:2}),
    data:expect.objectContaining({fiscalYear:null})}));
  expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
});

const file={buildingId:"b",revision:"v1",fileName:"Décompte 2025.pdf",storagePath:"temp/a",digest:"a".repeat(64),channel:"browser"};
it("ignore un dépôt si le portail a changé",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.syndicSource.findFirst.mockResolvedValue(null);
  expect((await importSyndic("society-1",file)).error).toBeTruthy();
  expect(archiveChargeOriginal).not.toHaveBeenCalled();
});
it("contrôle la version sous verrou et élimine les doubles dépôts",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  const cleanup=vi.fn(async()=>{});
  prismaMock.syndicSource.findFirst.mockResolvedValue({portalUrl:"https://site.fr",label:"Syndic"} as never);
  vi.mocked(archiveChargeOriginal).mockResolvedValue({fields:{mimeType:"image/jpeg"},discardIfUnlinked:cleanup} as never);
  prismaMock.syndicSource.updateMany.mockResolvedValueOnce({count:0}).mockResolvedValue({count:1});
  prismaMock.syndicEvidence.findUnique.mockResolvedValueOnce({documentId:"d"} as never).mockResolvedValue(null);
  prismaMock.document.create.mockResolvedValue({id:"d"} as never);
  expect((await importSyndic("society-1",file)).error).toBeTruthy();
  expect(await importSyndic("society-1",file)).toMatchObject({duplicate:true});
  expect(await importSyndic("society-1",file)).toMatchObject({duplicate:false});
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(prismaMock.document.create).toHaveBeenCalledTimes(1);
  expect(prismaMock.document.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({buildingId:"b",societyId:"society-1",syndicEvidence:{create:expect.objectContaining({fiscalYear:2025,kind:"STATEMENT"})}})}));
});

it("réserve la collecte aux administrateurs et efface le secret à la révocation",async()=>{
  const {configureCollection}=await import("./syndic");
  const input={buildingId:"b",revision:"r",access:null};
  mockAuthSession(UserRole.GESTIONNAIRE);
  expect((await configureCollection("society-1",input)).error).toBeTruthy();
  mockAuthSession(UserRole.ADMIN_SOCIETE);
  prismaMock.syndicSource.findFirst.mockResolvedValue({portalUrl:"https://myfoncia.com/"} as never);
  prismaMock.syndicSource.updateMany.mockResolvedValue({count:1});
  prismaMock.syndicSource.count.mockResolvedValue(1);
  expect(await configureCollection("society-1",input)).toEqual({error:""});
  expect(prismaMock.syndicSource.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    data:expect.objectContaining({account:null,secret:null,resume:""})
  }));
});

it("confirme chaque activation après relecture, sans divulguer la saisie",async()=>{
  const {configureCollection}=await import("./syndic");
  mockAuthSession(UserRole.ADMIN_SOCIETE);
  const input={buildingId:"b",revision:"r",access:{consent:true,login:"exemple",password:"mot-fictif",reference:"13 bis route de Béthune"}};
  prismaMock.syndicSource.findFirst.mockResolvedValue({portalUrl:"https://sqhndf.monespaceclient.immo/"} as never);
  prismaMock.syndicSource.updateMany.mockResolvedValue({count:1});
  prismaMock.syndicSource.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
  expect((await configureCollection("society-1",input)).error).toContain("non confirmé");
  expect(await configureCollection("society-1",input)).toEqual({error:""});
  expect(JSON.stringify(prismaMock.syndicSource.updateMany.mock.calls)).not.toContain("mot-fictif");
  expect(JSON.stringify(prismaMock.auditLog.create.mock.calls)).not.toContain("mot-fictif");
  input.access.reference="--12--";
  expect((await configureCollection("society-1",input)).error).toContain("référence");
  expect(prismaMock.syndicSource.updateMany).toHaveBeenCalledTimes(2);
});

it("archive le PDF direct avec sa destination et refuse un dépôt mixte",async()=>{
  const {archiveSyndicPdf}=await import("@/lib/charge-original");
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.syndicSource.findFirst.mockResolvedValue({portalUrl:"https://myfoncia.com/"} as never);
  prismaMock.syndicSource.updateMany.mockResolvedValue({count:1});
  prismaMock.syndicEvidence.findUnique.mockResolvedValue({documentId:"d"} as never);
  vi.mocked(archiveSyndicPdf).mockResolvedValue({fields:{},discardIfUnlinked:async()=>{}} as never);
  const data=new FormData();
  data.set("file",new Blob(["%PDF"]));
  expect((await importSyndic("society-1",file,data)).error).toBeTruthy();
  expect(await importSyndic("society-1",{...file,storagePath:""},data)).toMatchObject({duplicate:true});
  expect(archiveSyndicPdf).toHaveBeenCalledWith("society-1","b",file.fileName,expect.any(Blob),file.digest);
});

it("réserve la correction Powimo aux administrateurs et exige la confirmation",async()=>{
  const {applyPowimoNotices}=await import("./syndic");
  const input={buildingId:"b",revision:"r",consent:true};
  mockAuthSession(UserRole.GESTIONNAIRE);
  expect((await applyPowimoNotices("society-1",input)).error).toBeTruthy();
  mockAuthSession(UserRole.ADMIN_SOCIETE);
  expect((await applyPowimoNotices("society-1",{...input,consent:false})).error).toBeTruthy();
  expect(prismaMock.syndicSource.findFirst).not.toHaveBeenCalled();
});
