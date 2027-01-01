// @vitest-environment node
import {it,expect,vi} from "vitest";
import {NextRequest,NextResponse} from "next/server";
import {GET} from "@/app/api/tenants/[id]/statement-pdf/route";
import {prismaMock} from "@/test/mocks/prisma";
const stub=vi.hoisted(()=>({access:vi.fn(),render:vi.fn(),audit:vi.fn()}));
vi.mock("@/lib/api-society",()=>({requireActiveSocietyRouteContext:stub.access}));
vi.mock("@/lib/audit",()=>({createAuditLog:stub.audit}));
vi.mock("@/lib/env",()=>({env:{}}));
vi.mock("@/lib/tenant-statement-pdf",()=>({TenantStatementPdf:()=>null}));
vi.mock("@react-pdf/renderer",()=>({renderToBuffer:stub.render}));
vi.mock("@/actions/tenant-queries",()=>({getTenantAccountStatement:async()=>({invoices:[],adjustments:[],bankFlows:[],manualPayments:[]})}));
it.each(["stable","refus initial","révocation pendant rendu","changement pendant rendu","autre utilisateur","retrait pendant audit","archivage tardif"])("%s",async(mode)=>{
 vi.clearAllMocks();
 let user="U";let active=mode==="refus initial"?"": "A";
 stub.access.mockImplementation(()=>active?{societyId:active,userId:user}:new NextResponse(null,{status:403}));
 prismaMock.tenant.findFirst.mockResolvedValue({id:"T",societyId:"A",companyName:"Entreprise A",entityType:"PERSONNE_MORALE",society:{name:"A"}} as never);
 stub.audit.mockImplementation(async()=>{if(mode==="retrait pendant audit")active=""});
 stub.render.mockImplementation(async()=>{if(mode.startsWith("révocation"))active="";if(mode.startsWith("changement"))active="B";if(mode==="autre utilisateur")user="V";if(mode==="archivage tardif")prismaMock.tenant.findFirst.mockResolvedValue(null);return Buffer.from("%PDF-FICTIF-A")});
 const r=await GET(new NextRequest("https://exemple.invalid"),{params:Promise.resolve({id:"T"})});
 console.log(mode,"statut",r.status,"contrôles",stub.access.mock.calls.length,"octets A",(await r.text()).includes("FICTIF-A"));
 if(mode.includes("pendant rendu"))expect(stub.audit).not.toHaveBeenCalled();
 expect(r.status).toBe(mode==="stable"?200:403);
});
