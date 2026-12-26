import { it, expect, vi, beforeEach } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { readRoomDocument, batchRoomDocuments } from "./dataroom-preparation";
import { chatWithDocument } from "@/lib/document-ai";
import { consumeAiQuota } from "@/lib/ai-quota";
vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn() }));
vi.mock("@/lib/society-storage", () => ({
  downloadSocietyStorageFile: vi.fn(async () => ({ buffer: Buffer.from("pdf") })),
}));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: vi.fn() }));
vi.mock("@/lib/document-ai", () => ({ chatWithDocument: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
const doc = {
  storagePath: "documents/s/scan.pdf",
  fileName: "scan.pdf",
  mimeType: "application/pdf",
  fileSize: 123,
  fullText: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.document.findFirst.mockResolvedValue(doc as never);
  vi.mocked(consumeAiQuota).mockResolvedValue(null);
});
const read = () => readRoomDocument("s", "dr", "doc", "ocr", "");
it("ne remplace jamais une indexation concurrente", async () => {
  vi.mocked(chatWithDocument).mockResolvedValue("Bail\nFIN_OCR");
  prismaMock.document.updateMany.mockResolvedValue({ count: 0 });
  expect((await read()).error).toMatch(/déjà indexé/);
  expect(prismaMock.document.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ societyId: "s", fullText: null, storagePath: doc.storagePath }),
    }),
  );
});
it("une coupure de la transcription laisse le fichier intact", async () => {
  vi.mocked(chatWithDocument).mockResolvedValue("Début de texte");
  expect((await read()).error).toMatch(/incomplète/);
  expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
});
it("respecte la désactivation de l’IA et la protection des pièces bancaires", async () => {
  vi.mocked(consumeAiQuota).mockResolvedValue("IA désactivée");
  expect((await read()).error).toBe("IA désactivée");
  prismaMock.document.findFirst.mockResolvedValue({ ...doc, category:"rib" } as never);
  await read();
  expect(chatWithDocument).not.toHaveBeenCalled();
});
it("refuse un lot de plus de 100 pièces ou partiellement indisponible", async () => {
  await expect(batchRoomDocuments("s", "dr", { kind: "show", ids: Array(101).fill("a") })).rejects.toThrow();
  prismaMock.dataroomDocument.findMany.mockResolvedValue([]);
  await expect(batchRoomDocuments("s", "dr", { kind: "show", ids: ["a"] })).rejects.toThrow();
  expect(prismaMock.dataroomDocument.updateMany).not.toHaveBeenCalled();
});

it("masque les coordonnées bancaires du texte OCR avant retour et enregistrement",async()=>{
 const iban="FR76 3000 6000 0112 3456 7890 189";
 vi.mocked(chatWithDocument).mockResolvedValue("Bail "+iban+"\nFIN_OCR");
 prismaMock.document.updateMany.mockResolvedValue({count:1});
 expect((await read()).answer).not.toContain(iban);
 expect(prismaMock.document.updateMany.mock.calls[0][0].data.fullText).not.toContain(iban);
});
