import {it,expect,vi} from "vitest";
import {mockAuthSession} from "@/test/helpers";
import {prismaMock} from "@/test/mocks/prisma";
import {UserRole} from "@/generated/prisma/client";
import {assignEvidence,inspectSources} from "./syndic";
import {syncBuilding} from "@/lib/syndic-sync";
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));

it("n’autorise pas un gestionnaire à configurer les accès",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  expect((await inspectSources("society-1","b",{})).error).toBeTruthy();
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
it("une seule collecte peut prendre le verrou pour une version donnée",async()=>{
  prismaMock.syndicSource.findFirst.mockResolvedValue({revision:"r"} as never);
  prismaMock.syndicSource.updateMany.mockResolvedValue({count:0});
  expect((await syncBuilding("s","b")).error).toContain("déjà");
  expect(prismaMock.syndicSource.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({revision:"r",societyId:"s",buildingId:"b"})}));
  expect(prismaMock.document.create).not.toHaveBeenCalled();
});
