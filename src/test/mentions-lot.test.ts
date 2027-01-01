// @vitest-environment node
import {it,expect,vi} from "vitest";
import {emissionClearance,inspectClearance,recordClearance} from "@/lib/invoice-clearance";
const fixture=vi.hoisted(()=>{
 const items=new Map<string,Record<string,unknown>>();
 const history=new Map<string,Record<string,unknown>>();
 const db={
  invoice:{findFirst:async({where}:{where:{id:string,societyId:string}})=>where.societyId==="A"?items.get(where.id):null},
  auditLog:{
   findFirst:async({where}:{where:{entityId:string}})=>history.get(where.entityId),
   create:async({data}:{data:{entityId:string}})=>history.set(data.entityId,{...data,id:"log1",createdAt:new Date("2026-12-29")})
  },
  $queryRaw:async()=>[],
 };
 return {items,history,db:{...db,$transaction:async(fn:(tx:typeof db)=>unknown)=>fn(db)}};
});
vi.mock("@/lib/prisma",()=>({prisma:fixture.db}));
it("liste fictive : validation ciblée, autres pièces retenues, décision périmée et autre société",async()=>{
 const tenant={id:"t",societyId:"A",entityType:"PERSONNE_MORALE",companyName:"Démo",siren:"000123455"};
 const row={invoiceNumber:"F1",societyId:"A",tenantId:"t",tenant,society:{name:"Démo"},invoiceType:"REFACTURATION",lines:[{id:"l",label:"Service"}]};
 fixture.items.set("1",{...row,id:"1"});
 fixture.items.set("2",{...row,id:"2",invoiceNumber:"F2"});
 fixture.items.set("3",{...row,id:"3",invoiceNumber:"F3",tenant:{...tenant,siren:null}});
 const batch=()=>Promise.all(["1","2","3"].map(async id=>(await emissionClearance("A",id))?.mode??"blocage"));
 expect(await batch()).toEqual(["blocage","blocage","blocage"]);
 const v=(await inspectClearance("A","1"))!.version;
 const choice={quality:"professional",operation:"business",clause:"standard",verified:true,evidence:"TEST-1"};
 for(const change of [{verified:false},{clause:"autre"},{quality:"private"},{evidence:""}]){
  expect(await recordClearance("A","1","agent",v,{...choice,...change})).toBe(false);
 }
 expect(await recordClearance("A","1","agent",v,choice)).toBe(true);
 expect(await batch()).toEqual(["professional","blocage","blocage"]);
 expect(await emissionClearance("B","1")).toBeNull();
 expect(fixture.history.get("1")).toMatchObject({userId:"agent",societyId:"A",details:{decision:choice}});
 fixture.items.get("1")!.note="Version suivante";
 expect(await emissionClearance("A","1")).toBeNull();
});
