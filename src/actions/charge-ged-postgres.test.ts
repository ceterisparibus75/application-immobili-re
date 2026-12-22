// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { importChargeInvoice } from "./charge-import";
import { deleteDocument, getDocuments } from "./document";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "u" }),
  getOptionalSocietyActionContext: async () => ({ userId: "u" }),
  UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/document-fulltext", () => ({ extractAndStoreFullText: async () => {} }));
vi.mock("@/lib/charge-original", () => ({
  archiveChargeOriginal: async () => ({
    fields: { fileName: "fac.pdf", storagePath: "documents/s1/charges/fac.pdf", fileUrl: "/original", mimeType: "application/pdf" },
    discardIfUnlinked: async () => {},
  }),
}));

it("PostgreSQL · un seul original pour deux immeubles, liens réciproques et reprise sans doublon", async () => {
  const pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
  try {
    const lines = [];
    for (const name of ["A", "B"]) {
      const building = await pg.prisma.building.create({ data: {
        societyId: "s1", name, addressLine1: "1 rue Test", postalCode: "75001", city: "Paris", buildingType: "BUREAU",
      } });
      const category = await pg.prisma.chargeCategory.create({ data: {
        societyId: "s1", buildingId: building.id, name: "Eau", nature: "RECUPERABLE",
      } });
      lines.push({ description: name, amount: "20", buildingId: building.id, categoryId: category.id });
    }
    const doc = { lines, fingerprint: "a".repeat(64), total: "40", date: "2026-02-01",
      periodStart: "2026-01-01", periodEnd: "2026-01-31", supplier: "Service", reference: "FA1", paid: false };
    const source = { fileName: "fac.pdf", storagePath: "temp" };
    const result = await importChargeInvoice("s1", doc, source);
    expect(result).toMatchObject({ created: 2 });
    expect((await importChargeInvoice("s1", doc, source)).error).toMatch(/déjà/);
    const docs = await getDocuments("s1");
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ buildingId: null, category: "facture", linkedCharges: expect.arrayContaining([
      expect.objectContaining({ description: "FA1 · A" }), expect.objectContaining({ description: "FA1 · B" }),
    ]) });
    expect(await pg.prisma.charge.count({ where: { invoiceUrl: "/documents?documentId=" + docs[0].id } })).toBe(2);
    expect((await deleteDocument("s1", docs[0].id)).success).toBe(false);
  } finally { await pg.close(); }
}, 240000);
