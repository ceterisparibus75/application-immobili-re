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

it("établit l’état locatif au loyer en vigueur et en dates civiles de Paris",async()=>{
  const {roomLeaseInventory}=await import("./dataroom-preparation");
  prismaMock.lease.findMany.mockResolvedValue([{
    leaseNumber:"B1",startDate:new Date("2025-03-31T22:00:00Z"),endDate:new Date("2031-12-31T23:00:00Z"),
    paymentFrequency:"MENSUEL",lot:{number:"1",building:{name:"Résidence"}},_count:{leaseLots:1},
    currentRentHT:900,rentRevisions:[],amendments:[{effectiveDate:new Date("2099-01-01"),previousRentHT:750,newRentHT:900}]
  }] as never);
  const [item]=await roomLeaseInventory("s","dr",["immeuble"],[]);
  expect(item).toMatchObject({start:"2025-04-01",end:"2032-01-01",rent:750});
});

it.each(["Page 1\nILLISIBLE\nFIN_OCR", "Début\nFIN_OCR\nSuite\nFIN_OCR", "ILLISIBLE.\nFIN_OCR"])(
  "ne publie aucun index ambigu pour %s", async (answer) => {
    vi.mocked(chatWithDocument).mockResolvedValue(answer);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 });
    expect((await read()).error).toMatch(/incomplète/);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  },
);

it("ne divulgue pas le rejet simulé du fournisseur et permet une reprise explicite", async () => {
  vi.mocked(chatWithDocument).mockRejectedValueOnce(
    Object.assign(new Error("UnsupportedContent TEST-INTERNE"), { status: 400 }),
  );
  const result = await read();
  expect(result.error).toMatch(/Aucun texte enregistré/);
  expect(result.error).not.toMatch(/UnsupportedContent|TEST-INTERNE/);
  expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  expect(consumeAiQuota).toHaveBeenCalledTimes(1);
  vi.mocked(chatWithDocument).mockResolvedValueOnce("Page fictive\r\nFIN_OCR");
  prismaMock.document.updateMany.mockResolvedValue({ count: 1 });
  expect((await read()).answer).toContain("Page fictive");
  expect(prismaMock.document.updateMany).toHaveBeenCalledTimes(1);
  expect(prismaMock.document.updateMany.mock.calls[0][0].data).toEqual({ fullText: "Page fictive" });
});

it("refuse avant lecture une pièce absente de la société et de la dataroom", async () => {
  prismaMock.document.findFirst.mockResolvedValueOnce(null);
  await readRoomDocument("B", "roomB", "docA", "ocr", "");
  expect(prismaMock.document.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "docA", societyId: "B", deletedAt: null, dataroomDocuments: { some: { dataroomId: "roomB" } } },
  }));
  expect(consumeAiQuota).not.toHaveBeenCalled();
  expect(chatWithDocument).not.toHaveBeenCalled();
  expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
});

it.each([{ fileSize: 15000001 }, { mimeType: "image/tiff" }, { fullText: "Texte existant" }])(
  "écarte avant quota %j", async (change) => {
    prismaMock.document.findFirst.mockResolvedValueOnce({ ...doc, ...change } as never);
    expect((await read()).error).toBeTruthy();
    expect(consumeAiQuota).not.toHaveBeenCalled();
    expect(chatWithDocument).not.toHaveBeenCalled();
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  },
);
