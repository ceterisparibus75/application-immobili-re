// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {prismaMock as db} from "@/test/mocks/prisma";
import {downloadSocietyStorageFile} from "./society-storage";
import {readInvoiceOriginal} from "./invoice-original";

vi.mock("./pdf-evidence-db",()=>({withPdfEvidence:(_s:string,_i:string,read:(tx:typeof db)=>unknown)=>read(db)}));
vi.mock("./society-storage",()=>({downloadSocietyStorageFile:vi.fn()}));
const bytes=Buffer.from("%PDF-exemple");
const sentAt=new Date("2026-03-10T10:00:00Z");
const reference={storagePath:"invoices/S/original.pdf",sha256:createHash("sha256").update(bytes).digest("hex")};
const invoice={id:"F",tenantId:"T",leaseId:"X",societyId:"S",invoiceType:"APPEL_LOYER",
 fileUrl:"invoices/S/renvoi.pdf",sentAt,sentBy:null,resendEmailId:null,status:"ENVOYEE"};
const proof={...reference,proofId:"P"};
const confirmation={proofId:"P",event:"SEND_INVOICE_EMAIL",sentAt:sentAt.toISOString()};
const version={details:{...reference,format:"pdf-version",purpose:"envoi"}};
type Detail=Record<string,unknown>;
function journal(details:Detail[],later:Detail[]=[]){
 const rows=[...details.map(d=>({createdAt:sentAt,details:d})),
   ...later.map(d=>({createdAt:new Date(+sentAt+1000),details:d}))];
 db.auditLog.findMany.mockImplementation(args=>{
   const selected=args?.where?.action==="SEND_EMAIL"?rows:[version];
   return Promise.resolve(selected.slice(0,args?.take??selected.length)) as never;
 });
}
beforeEach(()=>{
 vi.clearAllMocks();
 vi.mocked(downloadSocietyStorageFile).mockResolvedValue({buffer:bytes,contentType:"application/pdf"});
 db.emailDeliveryProof.findMany.mockResolvedValue([{id:"P",entityId:"F",tenantId:"T",leaseId:"X",sentAt,
   attachmentStoragePath:reference.storagePath,attachmentSha256:reference.sha256}] as never);
});
it.each([
 {name:"preuve puis confirmation",rows:[proof,confirmation]},
 {name:"confirmation puis preuve",rows:[confirmation,proof]},
])("LCT09 même original, $name",async({rows})=>{
 journal(rows,[{...proof,proofId:"P2",storagePath:invoice.fileUrl}]);
 expect(await readInvoiceOriginal(invoice)).toEqual(new Uint8Array(bytes));
 expect(downloadSocietyStorageFile).toHaveBeenCalledWith(reference.storagePath,"S");
});
it.each([
 {name:"troisième preuve différente",extra:{...proof,proofId:"P2"}},
 {name:"troisième chemin différent",extra:{...proof,storagePath:invoice.fileUrl}},
 {name:"troisième empreinte différente",extra:{...proof,sha256:"0".repeat(64)}},
 {name:"troisième confirmation sans preuve",extra:{event:"SEND_INVOICE_EMAIL"}},
 {name:"troisième référence incomplète",extra:{proofId:"P",sha256:proof.sha256}},
])("LCT09 refus avant téléchargement, $name",async({extra})=>{
 journal([proof,confirmation,extra]);
 expect(await readInvoiceOriginal(invoice)).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});
it("LCT09 confirmation seule sans pièce, aucun repli sur le renvoi",async()=>{
 journal([confirmation],[proof]);
 expect(await readInvoiceOriginal(invoice)).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});

it("LCT09 refuse le renvoi même si un seul envoi a survécu au journal",async()=>{
 journal([proof]);
 db.emailDeliveryProof.findMany.mockResolvedValueOnce([{id:"P",entityId:"F",tenantId:"T",leaseId:"X",
  sentAt:new Date(+sentAt+31*86400000),attachmentStoragePath:reference.storagePath,attachmentSha256:reference.sha256}] as never);
 expect(await readInvoiceOriginal(invoice)).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});
it("LCT09 refuse deux origines même quand le chemin courant est unique",async()=>{
 db.auditLog.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
  {details:{...reference,tenantId:"T",leaseId:"X",previous:null,purpose:"generation"}},
  {details:{...reference,storagePath:"invoices/S/second.pdf",previous:null,purpose:"generation"}},
 ] as never);
 expect(await readInvoiceOriginal({...invoice,fileUrl:reference.storagePath,sentAt:null,status:"PAYE"})).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});

it("LCT09 refuse des générations contradictoires même avec un envoi attesté",async()=>{
 db.auditLog.findMany.mockResolvedValueOnce([{createdAt:sentAt,details:proof}] as never)
   .mockResolvedValueOnce([version,...["a","b"].map(name=>({details:{...reference,purpose:"generation",
     previous:null,storagePath:"invoices/S/"+name+".pdf"}}))] as never);
 expect(await readInvoiceOriginal(invoice)).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});
it("LCT09 refuse la confirmation qui mentionne un précédent envoi",async()=>{
 journal([proof],[{...confirmation,previousSentAt:sentAt.toISOString()}]);
 expect(await readInvoiceOriginal(invoice)).toBeNull();
 expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
});

describe("Versions envoyées",describeSentOriginal);
function describeSentOriginal() {
 const current={...invoice,invoiceNumber:"F-1"};
 const metadata={route:"/api/invoices/[id]/send-email",invoiceNumber:"F-1",
   invoiceType:"APPEL_LOYER",wasAlreadySent:false,pdfReservationId:"R"};
 const delivery={id:"P",entityId:"F",tenantId:"T",leaseId:"X",sentAt,
   attachmentStoragePath:reference.storagePath,attachmentSha256:reference.sha256,evidence:metadata};
 const closed={reservation_id:"R",society_id:"S",invoice_id:"F",tenant_id:"T",lease_id:"X",
   invoice_number:"F-1",invoice_type:"APPEL_LOYER",purpose:"envoi",previous_path:null,
   object_bucket:"documents",object_path:reference.storagePath,digest_sha256:reference.sha256};
 function purged(){
   db.auditLog.findMany.mockResolvedValue([]);
   db.emailDeliveryProof.findMany.mockResolvedValue([delivery] as never);
   db.$queryRaw.mockResolvedValue([closed]);
 }
 it("première pièce après purge, renvoi récent conservé",async()=>{
   purged();
   const later=new Date(+sentAt+2000);
   db.emailDeliveryProof.findMany.mockResolvedValue([delivery,{...delivery,id:"Q",sentAt:later,
     attachmentStoragePath:invoice.fileUrl,evidence:{...metadata,wasAlreadySent:true,pdfReservationId:"R2"}}] as never);
   db.auditLog.findMany.mockImplementation(args=>Promise.resolve(args?.where?.action==="SEND_EMAIL"?
     [{createdAt:later,details:{...proof,proofId:"Q",storagePath:invoice.fileUrl}}]:[]) as never);
   expect(await readInvoiceOriginal(current)).toEqual(new Uint8Array(bytes));
   expect(downloadSocietyStorageFile).toHaveBeenCalledWith(reference.storagePath,"S");
 });
 it.each([{digest_sha256:"0".repeat(64)},{tenant_id:"U"},{lease_id:null},{reservation_id:"R2"},
    {society_id:"B"},{purpose:"generation"}])("clôture divergente %o",async delta=>{
   purged();db.$queryRaw.mockResolvedValue([{...closed,...delta}]);
   expect(await readInvoiceOriginal(current)).toBeNull();
   expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
 });
 it("changement du titulaire de clôture pendant la lecture",async()=>{
   purged();db.$queryRaw.mockResolvedValueOnce([closed]).mockResolvedValue([{...closed,tenant_id:"U"}]);
   expect(await readInvoiceOriginal(current)).toBeNull();
   expect(downloadSocietyStorageFile).toHaveBeenCalledTimes(1);
 });
 it.each([{route:"/autre"},{invoiceNumber:"F-2"},{invoiceType:"AUTRE"}])(
   "métadonnées anciennes incompatibles %o",async evidence=>{
    journal([proof,confirmation]);
    db.emailDeliveryProof.findMany.mockResolvedValue([{...delivery,evidence}] as never);
    expect(await readInvoiceOriginal(current)).toBeNull();
    expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
 });
 it.each([true,false])("sans contexte, traces de preuve et confirmation distinctes %s",async distinct=>{
   purged();
   db.emailDeliveryProof.findMany.mockResolvedValue([{...delivery,evidence:null}] as never);
   const rows=distinct?[proof,confirmation]:[{...proof,...confirmation}];
   db.auditLog.findMany.mockImplementation(args=>Promise.resolve(args?.where?.action==="SEND_EMAIL"?
     rows.map(details=>({details,createdAt:sentAt})):[{details:{...version.details,tenantId:"T",leaseId:"X",
       previous:null,bucket:"documents",reservationId:"R"}}]) as never);
   expect(await readInvoiceOriginal(current)).toEqual(distinct?new Uint8Array(bytes):null);
   expect(downloadSocietyStorageFile).toHaveBeenCalledTimes(distinct?1:0);
 });
 it("pas de substitution avec le seul renvoi après purge",async()=>{
   purged();db.emailDeliveryProof.findMany.mockResolvedValue([{...delivery,evidence:{...metadata,wasAlreadySent:true}}] as never);
   expect(await readInvoiceOriginal(current)).toBeNull();
   expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
 });
}
