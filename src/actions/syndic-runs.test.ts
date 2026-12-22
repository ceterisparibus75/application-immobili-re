import {it,expect,vi} from "vitest";
import {mockAuthSession} from "@/test/helpers";
import {prismaMock as db} from "@/test/mocks/prisma";
import {UserRole} from "@/generated/prisma/client";
import {startSyndicRun,syndicHistory} from "./syndic-runs";

it("interdit un lancement au gestionnaire",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  expect((await startSyndicRun("society-1",{mode:"manual",buildingId:"b",revision:"r"})).error).toBeTruthy();
  expect(db.syndicSource.findFirst).not.toHaveBeenCalled();
});
it("montre les documents archivés avant interruption du passage et écarte les liens étrangers",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  db.building.findFirst.mockResolvedValue({id:"b"} as never);
  db.auditLog.findMany.mockResolvedValueOnce([{id:"r",createdAt:new Date(0),details:{revision:"old",lease:new Date(0).toISOString(),label:"Syndic",mode:"manual"}}] as never)
    .mockResolvedValueOnce(["b","autre"].map(buildingId=>({entityId:"r",entity:"SyndicRunDocument",details:{buildingId,documentId:"doc-"+buildingId}})) as never);
  db.syndicEvidence.findMany.mockResolvedValue([{buildingId:"b",documentId:"doc-b",document:{buildingId:"b",fileName:"Eau.pdf"}}] as never);
  const result=await syndicHistory("society-1","b");
  expect(db.syndicEvidence.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    buildingId:"b",societyId:"society-1",documentId:{in:["doc-b"]}
  })}));
  expect(result.items[0]).toMatchObject({pending:false,ok:false,documents:[{id:"doc-b",name:"Eau.pdf"}]});
});
it("ne bloque pas un nouvel accès après révocation et borne le journal à dix passages",async()=>{
  mockAuthSession(UserRole.GESTIONNAIRE);
  db.building.findFirst.mockResolvedValue({id:"b"} as never);
  const nextAt=new Date(Date.now()+360000);
  db.syndicSource.findFirst.mockResolvedValue({revision:"new",nextAt,resume:"testing"} as never);
  db.auditLog.findMany.mockResolvedValueOnce(Array.from({length:11},(_,i)=>({id:String(i),createdAt:new Date(),details:{
    mode:"test",label:"Syndic",revision:i?"old":"new",lease:nextAt.toISOString()
  }})) as never).mockResolvedValueOnce([]);
  const data=await syndicHistory("society-1","b");
  expect(data.items).toHaveLength(10);
  expect(data.next).toBe("9");
  expect(data.items.filter(r=>r.pending).map(r=>r.id)).toEqual(["0"]);
});
