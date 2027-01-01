// @vitest-environment node
import {it,expect,vi} from "vitest";
import {prismaMock as db} from "@/test/mocks/prisma";
import {canReleaseStatement} from "@/app/(app)/locataires/[id]/statement-access";
const stub=vi.hoisted(()=>({cookie:vi.fn(),access:vi.fn(),rights:vi.fn()}));
vi.mock("next/headers",()=>({cookies:async()=>({get:stub.cookie})}));
vi.mock("@/lib/action-society",()=>({getOptionalSocietyActionContext:stub.access}));
vi.mock("@/lib/permissions",()=>({getEffectivePermissions:stub.rights}));
for(const format of ["csv","pdf"] as const){
 it.each(["stable","cookie absent","B","compte","rôle","lecture","archivé","session"])("autorisation "+format+" %s",async(mode)=>{
  vi.clearAllMocks();
  stub.cookie.mockReturnValue(mode==="cookie absent"?undefined:{value:mode==="B"?"B":"A"});
  stub.access.mockResolvedValue(mode==="session"?null:{societyId:"A",userId:mode==="compte"?"V":"U"});
  db.tenant.findFirst.mockResolvedValue(mode==="archivé"?null:{id:"T"} as never);
  stub.rights.mockResolvedValue({role:mode==="rôle"?"COMPTABLE":"GESTIONNAIRE",permissions:{locataires:mode==="lecture"?[]:["read"]}});
  expect(await canReleaseStatement("A","T",JSON.stringify(["U","GESTIONNAIRE"]),format)).toBe(mode==="stable");
  if(mode==="stable"){
   expect(stub.access).toHaveBeenCalledWith("A",{module:"locataires",permission:"read",...(format==="pdf"?{minRole:"COMPTABLE"}:{})});
   expect(db.tenant.findFirst).toHaveBeenCalledWith({where:{id:"T",societyId:"A",deletedAt:null},select:{id:true}});
  }
 });
}
