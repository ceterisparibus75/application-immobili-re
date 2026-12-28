// @vitest-environment node
import {it,expect,vi,afterEach} from "vitest";
import {reviewFile,readOriginal} from "../src/lib/reception-file";
import {receptionSession} from "../src/lib/reception-session";
const state=vi.hoisted(()=>({user:"un",active:"A",sql:vi.fn(),role:vi.fn()}));
vi.mock("@/lib/auth-session",()=>({getFullSession:async()=>state.user?{user:{id:state.user}}:null}));
vi.mock("@/lib/active-society",()=>({getOptionalAccessibleActiveSocietyId:async()=>state.active}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:async(fn: (tx:unknown)=>unknown)=>fn({$executeRaw:state.role,$queryRaw:state.sql})}}));
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();state.user="un";state.active="A"});
it("fermé sans activation",async()=>{
 vi.stubEnv("MG_SHARED_RECEIPTS","0");
 expect(await receptionSession(reviewFile)).toBeNull();expect(state.role).not.toHaveBeenCalled();
});
it("sélectionne le rôle restreint et le propriétaire authentifié",async()=>{
 vi.stubEnv("NODE_ENV","production");vi.stubEnv("MG_SHARED_RECEIPTS","1");
 state.sql.mockResolvedValue([]);
 expect(await receptionSession(reviewFile)).toBeNull();
 expect(state.role.mock.calls[0][0][0]).toBe("SET LOCAL ROLE mg_inbox_view");
 expect(state.sql.mock.calls[0][1]).toBe("un");
});
it("refuse les décisions avant toute écriture",async()=>{
 vi.stubEnv("NODE_ENV","production");
 const q=vi.fn();
 await expect(reviewFile(q,{user:"un",active:"A"},{digest:"x",revision:"y",society:"A",reason:"preuve"})).rejects.toThrow("Consultation seule");
 expect(q).not.toHaveBeenCalled();
});
it("ne livre aucun original si la société active est hors périmètre",async()=>{
 vi.stubEnv("NODE_ENV","production");
 const q=vi.fn().mockResolvedValue([{companies:[{id:"A",name:"Exemple",siren:"000000001"}]}]);
 expect(await readOriginal(q,{user:"un",active:"B"},"x")).toBeNull();expect(q).toHaveBeenCalledTimes(1);
});
it("aucun repli sur le rôle général",async()=>{
 vi.stubEnv("MG_SHARED_RECEIPTS","1");vi.stubEnv("NODE_ENV","production");
 state.role.mockRejectedValueOnce(Error("indisponible"));
 await expect(receptionSession(reviewFile)).rejects.toThrow("indisponible");expect(state.sql).not.toHaveBeenCalled();
});
it("montre le téléchargement sans formulaire de décision",async()=>{
 vi.stubEnv("MG_INBOX_RESTRICTED","1");
 const {createElement}=await import("react");
 const {renderToStaticMarkup}=await import("react-dom/server");
 const {FileCommune}=await import("../src/app/(app)/banque/factures-fournisseurs/file-commune");
 const {hash}=await import("../src/lib/cloud-drive/providers");
 const bytes=Buffer.from("%PDF-1.4 test");const digest=hash(bytes);
 const company={id:"A",siren:"000000001",name:"Exemple Nord"};
 const q=vi.fn(async (sql:TemplateStringsArray)=>{
  const t=sql.join("?");
  if(t.includes("SELECT bytes"))return [{bytes}];
  if(t.includes("source_box"))return [{enabled:true,box:"b",companies:[company],contacts:[],last:null}];
  if(t.includes("members("))return [company];
  if(t.includes("JOIN mg_reception.origin"))return [{digest,controls:[],doc:null,sender:"",verified:false,message:"m",stamp:"s",seen:"2026-01-01",society:null}];
  return [];
 });
 const ctx={user:"un",active:"A"};
 const data=await reviewFile(q as unknown as import("../src/lib/reception-file").ReadSql,ctx);
 expect(data?.readOnly).toBe(true);
 const html=renderToStaticMarkup(createElement(FileCommune,{data:data!,submit:async()=>{}}));
 expect(html).toContain("original?id="+digest);expect(html).not.toContain("<form");
 for(const canFile of [false,true]){
   const items=data!.items.map(r=>({...r,reason:null,canFile,assigned:null}));
   const render=(readOnly:boolean)=>renderToStaticMarkup(createElement(FileCommune,{data:{...data!,items,readOnly},submit:async()=>{}}));
   expect(render(false)).toContain(canFile?"Classer sans créer de dette":"Attribuer sans importer");
   expect(render(true)).not.toContain("<form");
 }
 expect(Buffer.from((await readOriginal(q as unknown as import("../src/lib/reception-file").ReadSql,ctx,digest))!)).toEqual(bytes);
 await expect(reviewFile(vi.fn(),ctx,{mode:"file",digest,revision:"1",society:"A",reason:"preuve"})).rejects.toThrow("Consultation seule");
});
