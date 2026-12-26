import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { searchSellerInventory } from "./dataroom-seller-review";
import { consumeAiQuota } from "@/lib/ai-quota";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { reviewRoomInventory } from "@/lib/document-ai";

vi.mock("@/lib/action-society", () => ({ requireSocietyActionContext: vi.fn() }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: vi.fn() }));
vi.mock("@/lib/dataroom-entitlements", () => ({ hasDataroomTier: vi.fn() }));
vi.mock("@/lib/document-ai", () => ({ reviewRoomInventory: vi.fn() }));

const doc = {
  section: "Baux",
  accessLevel: "VISIBLE",
  document: {
    id: "docA",
    fileName: "Bail.pdf",
    aiTags: [],
    versionNumber: 2,
    aiSummary: "Indexation annuelle · secret@entreprise.com FR76 3000 6000 0112 3456 7890 189",
  },
};
const hit = {
  fichier: "P1",
  extrait: "Indexation annuelle",
  controle: "Rapprocher avec la date anniversaire.",
};
const room = { documents: [doc, { ...doc, document: { ...doc.document, id: "docB", fileName: "RIB.pdf" } }] };
const run = () =>
  searchSellerInventory("s", "dr", { question: "Échéances de révision ?", section: "", publishedOnly: true });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasDataroomTier).mockResolvedValue(true);
  vi.mocked(consumeAiQuota).mockResolvedValue(null);
  vi.mocked(reviewRoomInventory).mockResolvedValue(JSON.stringify([hit]));
  prismaMock.dataroom.findFirstOrThrow.mockResolvedValue(room as never);
});
it("cite les pièces du périmètre et écarte les sources inventées, doublons et citations absentes", async () => {
  vi.mocked(reviewRoomInventory).mockResolvedValueOnce(
    JSON.stringify([{ ...hit, fichier: "P2" }, { ...hit, extrait: "Inventé" }, hit, hit]),
  );
  const report = await run();
  expect(report.hits).toHaveLength(1);
  expect(report.hits?.[0]).toMatchObject({ name: "Bail.pdf", id: "docA", excerpt: "Indexation annuelle" });
  expect(report.discarded).toBe(3);
  expect(vi.mocked(reviewRoomInventory).mock.calls[0][0]).not.toMatch(/RIB|secret@|FR76 3000|docA/);
  expect(prismaMock.dataroom.findFirstOrThrow.mock.calls[0][0]).toMatchObject({
    where: { id: "dr", societyId: "s" },
    select: {
      documents: { where: { document: { societyId: "s", deletedAt: null }, accessLevel: { not: "HIDDEN" } } },
    },
  });
});
it("refuse avant appel IA un autre forfait, un quota épuisé ou une sélection trop grande", async () => {
  vi.mocked(hasDataroomTier).mockResolvedValueOnce(false);
  await expect(run()).rejects.toThrow();
  expect(prismaMock.dataroom.findFirstOrThrow).not.toHaveBeenCalled();
  prismaMock.dataroom.findFirstOrThrow.mockResolvedValueOnce({ documents: Array(201).fill(doc) } as never);
  expect((await run()).error).toMatch(/200/);
  expect(consumeAiQuota).not.toHaveBeenCalled();
  vi.mocked(consumeAiQuota).mockResolvedValueOnce("Quota épuisé");
  expect((await run()).error).toBe("Quota épuisé");
  expect(reviewRoomInventory).not.toHaveBeenCalled();
});
it("n’affiche pas une analyse incomplète ou devenue obsolète", async () => {
  vi.mocked(reviewRoomInventory).mockResolvedValueOnce("[");
  expect((await run()).error).toMatch(/incomplète/);
  prismaMock.dataroom.findFirstOrThrow
    .mockResolvedValueOnce(room as never)
    .mockResolvedValueOnce({ documents: [] } as never);
  expect((await run()).error).toMatch(/changé/);
});
it("traite les caractères de motif comme du texte dans le nom de section", async () => {
  await searchSellerInventory("s", "dr", { question: "Quelles échéances ?", section: "Lot_100%", publishedOnly: true });
  expect(prismaMock.dataroom.findFirstOrThrow.mock.calls[0][0]).toMatchObject({
    select: { documents: { where: { section: { equals: String.raw`Lot\_100\%`, mode: "insensitive" } } } },
  });
});
