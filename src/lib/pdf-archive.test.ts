// @vitest-environment node
import { it, expect, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { archivePdf } from "./pdf-archive";
import { importFingerprint } from "./import-fingerprint";
import { leaseHasFile } from "./portal-files";
const bytes = Buffer.from("%PDF-test");
const invoice = { id:"i", societyId:"s", issueDate:new Date("2026-03-01"), invoiceType:"QUITTANCE", tenantId:"t", leaseId:"l", fileUrl:null };
const upload = vi.fn();
const storage = { storage:{ from:()=>({ upload }) } } as never;
it("archive une quittance avec la GED et sans écrasement", async () => {
  upload.mockResolvedValue({error:null});
  prismaMock.invoice.updateMany.mockResolvedValue({count:1});
  const v=await archivePdf(storage,"documents",invoice,bytes,"q.pdf","generation");
  expect(upload).toHaveBeenCalledWith(v.path,bytes,expect.objectContaining({upsert:false}));
  expect(prismaMock.document.create).toHaveBeenCalledWith({data:expect.objectContaining({storagePath:v.path,leaseId:"l"})});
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
  expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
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
