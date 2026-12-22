import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { importChargeInvoice } from "./charge-import";
import { finalizeChargeReport } from "./charge";
import { invoiceSchema } from "@/lib/charge-import";
import { lotChargesAtCents, savedLotCharges } from "@/lib/charge-lots";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { discard } = vi.hoisted(() => ({ discard: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/charge-original", () => ({
  archiveChargeOriginal: vi.fn(async () => ({ fields: { storagePath: "documents/society-1/charges/a.pdf" }, discardIfUnlinked: discard })),
}));
vi.mock("@/lib/document-fulltext", () => ({ extractAndStoreFullText: vi.fn().mockResolvedValue(undefined) }));
const original = { fileName: "fac.pdf", storagePath: "temp/user-1/test.pdf" };
const buildingId = "clh3x2z4k0000qh8g7z1y2v3t";
const categoryId = "clh3x2z4k0001qh8g7z1y2v3u";
const doc = {
  fingerprint: "a".repeat(64), reference: "FA1", supplier: "Syndic", total: "110,10", paid: false,
  date: "2026-03-16", periodStart: "2026-04-01", periodEnd: "2026-06-30",
  lines: ["100,01", "10.09"].map(amount => ({ amount, description: "Entretien", buildingId, categoryId })),
};

describe("Import de factures de charges", () => {
  beforeEach(() => {
    mockAuthSession();
    discard.mockClear();
    prismaMock.charge.findMany.mockResolvedValue([]);
    prismaMock.document.create.mockResolvedValue({ id: "ged1" } as never);
    prismaMock.chargeCategory.findMany.mockResolvedValue([{ id: categoryId, buildingId }] as never);
  });

  it("crée les postes dans une transaction avec une identité stable pour chaque PDF", async () => {
    expect(await importChargeInvoice("society-1", doc, original)).toEqual({ created: 2, documentId: "ged1" });
    const data = prismaMock.charge.createMany.mock.calls[0][0]?.data;
    expect(data).toMatchObject([{ amount: 100.01, invoiceUrl: "/documents?documentId=ged1" }, { amount: 10.09, invoiceUrl: "/documents?documentId=ged1" }]);
    expect(prismaMock.document.create).toHaveBeenCalledOnce();
    expect(discard).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.createMany).toHaveBeenCalledOnce();
    await importChargeInvoice("society-1", doc, original);
    expect(prismaMock.charge.createMany.mock.calls[1][0]?.data).toEqual(data);
  });

  it("conserve le report sur le PDF sans recréer la dépense et contrôle le total brut", async () => {
    const input={...doc,lines:[doc.lines[0],{...doc.lines[1],categoryId:"",kind:"previous" as const,periodStart:"invalide"}]};
    prismaMock.charge.findMany.mockResolvedValueOnce([{id:"a",amount:110.10,buildingId,description:"Ancien appel",extraInvoiceUrls:[]}] as never);
    expect((await importChargeInvoice("society-1",input,original)).error).toMatch(/Doublon/);
    expect(await importChargeInvoice("society-1",input,original)).toMatchObject({created:1});
    expect(prismaMock.charge.createMany.mock.calls[0][0]?.data).toMatchObject([{amount:100.01}]);
    expect(invoiceSchema.safeParse({...input,lines:[{...input.lines[1],amount:doc.total}]}).success).toBe(false);
  });

  it.each([{ total: "110.11" }, { total: "110.101" }, { date: "2026-02-29" }, { periodEnd: "2026-01-01" }])("refuse %o", patch => {
    expect(invoiceSchema.safeParse({ ...doc, ...patch }).success).toBe(false);
  });

  it("nettoie le PDF si une écriture échoue", async () => {
    prismaMock.charge.createMany.mockRejectedValueOnce(Error("panne"));
    expect((await importChargeInvoice("society-1", doc, original)).error).toBeTruthy();
    expect(discard).toHaveBeenCalledOnce();
  });

  it("refuse une catégorie d’un autre immeuble", async () => {
    prismaMock.chargeCategory.findMany.mockResolvedValue([{ id: categoryId, buildingId: "autre" }] as never);
    expect((await importChargeInvoice("society-1", doc, original)).error).toMatch(/catégories/);
    expect(prismaMock.charge.createMany).not.toHaveBeenCalled();
  });

  it("ne réimporte pas le fichier même après confirmation de similarité", async () => {
    prismaMock.charge.findFirst.mockResolvedValue({ id: "existante" } as never);
    expect((await importChargeInvoice("society-1", doc, original, "confirmé")).error).toMatch(/déjà/);
    expect(prismaMock.charge.createMany).not.toHaveBeenCalled();
  });

  it("reconnaît la référence fournisseur même si le montant a changé et ignore un autre immeuble", async () => {
    const row = { id: "c", amount: 140, supplierName: "Syndic", description: "Facture Syndic n°FA1" };
    prismaMock.charge.findMany.mockResolvedValueOnce([{ ...row, buildingId }] as never);
    expect(await importChargeInvoice("society-1", doc, original)).toMatchObject({ similar: true });
    expect(prismaMock.document.create).not.toHaveBeenCalled();
    prismaMock.charge.findMany.mockResolvedValueOnce([{ ...row, buildingId: "autre" }] as never);
    expect(await importChargeInvoice("society-1", doc, original)).toMatchObject({ created: 2 });
  });

  it("signale un montant similaire avant écriture", async () => {
    prismaMock.charge.findMany.mockResolvedValueOnce([{ id: "1", buildingId, amount: 110.1, description: "FA1" }] as never);
    expect(await importChargeInvoice("society-1", doc, original)).toMatchObject({ similar: true });
    expect(prismaMock.charge.createMany).not.toHaveBeenCalled();
  });

  it("ne finalise que les montants contrôlés", async () => {
    const reviewed = { details: { categories: ["Eau"] }, totalCharges: 100, totalProvisions: 80, balance: 20, periodStart: new Date(), periodEnd: new Date() };
    prismaMock.chargeRegularization.findFirst.mockResolvedValue({...reviewed,leaseId:"lease-1",fiscalYear:reviewed.periodStart.getFullYear()} as never);
    prismaMock.chargeRegularization.updateMany.mockResolvedValue({ count: 0 });
    expect((await finalizeChargeReport("society-1", "reg", reviewed)).success).toBe(false);
    expect(prismaMock.chargeRegularization.updateMany.mock.calls[0][0].where).toMatchObject({ ...reviewed, details: { equals: reviewed.details }, isFinalized: false });
  });

  it("conserve les centimes malgré les proratas et distingue un décompte sans détail", () => {
    const lotCharges = lotChargesAtCents(new Map([["a", 3.335], ["b", 3.335], ["c", -0.01]]), 6.66);
    expect(savedLotCharges({ lotCharges }).reduce((s, l) => s + Math.round(l.amount * 100), 0)).toBe(666);
    expect(savedLotCharges({})).toEqual([]);
  });
});
