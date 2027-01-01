// @vitest-environment node
import { beforeEach, it, expect, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { archivePdf } from "./pdf-archive";
import { importFingerprint } from "./import-fingerprint";
import { leaseHasFile } from "./portal-files";
vi.mock("./pdf-evidence-db",()=>({withPdfWriter:(_s:string,_i:string,fn:(tx:typeof prismaMock)=>Promise<unknown>)=>fn(prismaMock)}));
const bytes = Buffer.from("%PDF-test");
const invoice = { id:"i", updatedAt:new Date(), societyId:"s", issueDate:new Date("2026-03-01"), invoiceType:"QUITTANCE" as const, tenantId:"t", leaseId:"l", fileUrl:null };
const upload = vi.fn();
const storage = { storage:{ from:()=>({ upload }) } } as never;
beforeEach(()=>{
  upload.mockClear();
  prismaMock.$queryRaw.mockImplementation(query=>Promise.resolve(
    Array.isArray(query) && query[0].includes("AS confirmed") ? [{confirmed:true}] : Array.isArray(query) && query[0].includes("AS visible") ? [{visible:true}] : []
  ) as ReturnType<typeof prismaMock.$queryRaw>);
  prismaMock.$executeRaw.mockResolvedValue(1);
  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  prismaMock.auditLog.findMany.mockResolvedValue([]);
});
it("archive une quittance avec la GED et sans écrasement", async () => {
  upload.mockResolvedValue({error:null});
  prismaMock.invoice.updateMany.mockResolvedValue({count:1});
  const v=await archivePdf(storage,"documents",invoice,bytes,"q.pdf","generation");
  expect(upload).toHaveBeenCalledWith(v.path,bytes,expect.objectContaining({upsert:false}));
  expect(prismaMock.document.create).toHaveBeenCalledWith({select:{id:true},data:expect.objectContaining({storagePath:v.path,leaseId:"l"})});
  expect(v.sha256).toHaveLength(64);
});
it("n'écrase pas une version existante lors d'un renvoi", async () => {
  upload.mockResolvedValue({error:null});
  const run=()=>archivePdf(storage,"documents",{...invoice,fileUrl:"old"},bytes,"q.pdf","envoi");
  expect((await run()).path).not.toBe((await run()).path);
  expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
});
it("interrompt la préparation en cas de panne du stockage", async () => {
  upload.mockResolvedValue({error:true});
  await expect(archivePdf(storage,"documents",invoice,bytes,"q.pdf","envoi")).rejects.toThrow();
  expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1);
  expect(prismaMock.auditLog.create).toHaveBeenCalledWith({select:{id:true},data:expect.objectContaining({entity:"InvoicePdfReservation"})});
});
it("signale un doublon de la société sans fusion",async()=>{
  prismaMock.auditLog.findFirst.mockResolvedValue({id:"old"} as never);
  const f=await importFingerprint("s",bytes);
  expect(f.duplicateDetected).toBe(true);
  expect(prismaMock.auditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({societyId:"s"})}));
});
it("maintient les pièces de reprise hors portail",()=>{
  expect(leaseHasFile({leaseFileStoragePath:"documents/s/leases/l/reprise-interne-1.pdf"})).toBe(false);
});

it("ne rend et ne dépose rien après une réservation perdue",async()=>{
  upload.mockClear();
  prismaMock.invoice.findFirst.mockResolvedValue(null);
  const render=vi.fn(async()=>bytes);
  await expect(archivePdf(storage,"documents",invoice,render,"q.pdf","generation")).rejects.toThrow("Original déjà réservé");
  expect(render).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  expect(prismaMock.document.create).not.toHaveBeenCalled();
});
it.each(["sha256","storagePath","tenantId","leaseId","purpose","bucket","previous","reservationId"])(
  "interrompt un nouveau dépôt si la version ne confirme pas %s",async(field)=>{
    const details={purpose:"generation",storagePath:"quittances/s/1.pdf",tenantId:"t",leaseId:"l",
      sha256:"a".repeat(64),bucket:"documents",previous:null};
    prismaMock.auditLog.findMany.mockResolvedValue([
      {id:"r",entity:"InvoicePdfReservation",details:{...details,format:"pdf-reservation"}},
      {id:"v",entity:"Invoice",details:{...details,format:"pdf-version",reservationId:"r",[field]:"autre"}},
    ] as never);
    await expect(archivePdf(storage,"documents",invoice,bytes,"q.pdf","envoi")).rejects.toThrow("rapprocher");
    expect(upload).not.toHaveBeenCalled();
  });
it("bloque avant rendu si le registre privé est indisponible",async()=>{
  prismaMock.$queryRaw.mockResolvedValueOnce([]).mockRejectedValueOnce(Error("table absente"));
  const render=vi.fn(async()=>bytes);
  await expect(archivePdf(storage,"documents",invoice,render,"q.pdf","generation")).rejects.toThrow("Registre indisponible");
  expect(render).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});
it("n'envoie rien si la réservation durable a été perdue",async()=>{
  prismaMock.$executeRaw.mockResolvedValueOnce(0);
  await expect(archivePdf(storage,"documents",invoice,bytes,"q.pdf","generation")).rejects.toThrow("Réservation concurrente");
  expect(upload).not.toHaveBeenCalled();
});

it.each(["avant validation","après validation"])("refuse avant dépôt si la ligne est invisible %s",async(mode)=>{
  let seen=0;
  prismaMock.$queryRaw.mockImplementation(query=>{
    if(Array.isArray(query) && query[0].includes("AS confirmed")) return Promise.resolve([{confirmed:true}]) as ReturnType<typeof prismaMock.$queryRaw>;
    const visible=Array.isArray(query) && query[0].includes("AS visible") &&
      ++seen===1 && mode==="après validation";
    return Promise.resolve(visible ? [{visible:true}] : []) as ReturnType<typeof prismaMock.$queryRaw>;
  });
  await expect(archivePdf(storage,"documents",invoice,bytes,"q.pdf","generation")).rejects.toThrow();
  expect(seen).toBe(mode==="avant validation"?1:2);
  expect(upload).not.toHaveBeenCalled();
});
it.each([1,2,3])("retrait du droit de clôture à l'étape %i",async(stage)=>{
  let attempts=0;
  prismaMock.$executeRaw.mockImplementation(query=>{
    if (Array.isArray(query) && query[0].includes("DELETE FROM") && ++attempts===stage)
      throw Error("Clôture refusée");
    return Promise.resolve(1) as ReturnType<typeof prismaMock.$executeRaw>;
  });
  prismaMock.invoice.updateMany.mockResolvedValue({count:1});
  upload.mockResolvedValue({error:null});
  await expect(archivePdf(storage,"documents",invoice,bytes,"q.pdf","generation")).rejects.toThrow();
  expect(attempts).toBe(stage);
  expect(upload).toHaveBeenCalledTimes(stage===3?1:0);
});
