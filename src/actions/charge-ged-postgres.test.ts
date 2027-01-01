// @vitest-environment node
const active = vi.hoisted(() => ({ value: "s1" as string | undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "active-society-id" && active.value ? { value: active.value } : undefined }) }));
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { importChargeInvoice } from "./charge-import";
import { deleteDocument, getDocuments } from "./document";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("@/lib/revalidate-analytics",()=>({revalidateSocietyAnalytics:vi.fn()}));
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
    await pg.prisma.user.create({data:{id:"u",email:"u@example.invalid",passwordHash:"fixture"}});
    await pg.prisma.userSociety.create({data:{userId:"u",societyId:"s1",role:"ADMIN_SOCIETE"}});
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
    const {searchChargeBank,confirmChargeBank}=await import("./charge-bank");
    const account=await pg.prisma.bankAccount.create({data:{societyId:"s1",accountName:"Courant",bankName:"Banque",ibanEncrypted:"test"}});
    await pg.prisma.fiscalYear.create({data:{societyId:"s1",year:2026,startDate:new Date("2026-01-01"),endDate:new Date("2026-12-31")}});
    const tx=await pg.prisma.bankTransaction.create({data:{bankAccountId:account.id,label:"VIR Service",amount:-40,transactionDate:new Date("2026-02-02")}});
    const id=(await pg.prisma.charge.findFirstOrThrow({where:{societyId:"s1"}})).id;
    const found=await searchChargeBank("s1",id);
    expect(found.amount).toBe(40);
    expect(found.items).toHaveLength(2);
    const input={id,transactionId:tx.id,token:found.candidates[0].token!,confirmed:true as const};
    expect((await confirmChargeBank("s1",{...input,token:"a".repeat(64)})).error).toBeTruthy();
    expect((await confirmChargeBank("s1",input)).error).toBeNull();
    expect((await confirmChargeBank("s1",input)).error).toBeTruthy();
    expect(await pg.prisma.charge.count({where:{bankTransactionId:tx.id,isPaid:true}})).toBe(2);
    expect(await pg.prisma.journalEntry.count({where:{journalType:"BQUE"}})).toBe(1);
    expect((await searchChargeBank("s1",id)).linked?.id).toBe(tx.id);
    expect((await deleteDocument("s1", docs[0].id)).success).toBe(false);
  } finally { await pg.close(); }
}, 240000);

it("fusion atomique · conserve les PDF, le règlement et la facture, refuse les comparaisons périmées", async () => {
  const { mergeCharges } = await import("./charge-merge");
  const { reviewMerge } = await import("@/lib/charge-merge");
  const pg = await createPgliteDatabase();
  const db = pg.prisma;
  holder.prisma = db;
  try {
    const societyId = "s1";
    const { id: buildingId } = await db.building.create({ data: {
      societyId, name: "Paris", addressLine1: "1 rue Test", postalCode: "75001", city: "Paris", buildingType: "BUREAU",
    } });
    const { id: categoryId } = await db.chargeCategory.create({ data: { societyId, buildingId, name: "Eau", nature: "RECUPERABLE" } });
    const date = new Date("2026-03-16T00:00:00Z");
    const common = { date, periodStart: date, periodEnd: date, amount: 243, societyId, buildingId, categoryId };
    const source = { fileName: "fac.pdf", storagePath: "temp" };
    const doc = { lines: [{ amount: "243", description: "Eau", buildingId, categoryId }], fingerprint: "b".repeat(64),
      total: "243", date: "2026-03-16", periodStart: "2026-03-16", periodEnd: "2026-03-16", supplier: "Service", reference: "FA1", paid: true };
    const imported = await importChargeInvoice(societyId, doc, source);
    if (!("documentId" in imported)) throw Error(imported.error);
    const a = await db.charge.findFirstOrThrow({ where: { societyId } });
    const path = "documents/s1/supplier-invoices/b.pdf";
    const b = await db.charge.create({ data: { ...common, description: "Facture", invoiceUrl: path } });
    const bill = await db.supplierInvoice.create({ data: { societyId, chargeId: b.id, status: "VALIDATED",
      supplierName: "Service", amountTTC: 243, fileName: "b.pdf", storagePath: path, fileUrl: path, journalEntryId: "ac" } });
    const ids = [a.id, b.id];
    const review = () => reviewMerge(db, societyId, ids);
    const input = { first: a.id, second: b.id, preferred: a.id, validated: true as const, token: (await review())!.token };
    expect((await mergeCharges("other", input)).error).toBeTruthy();
    expect((await mergeCharges(societyId, { ...input, preferred: "other" })).error).toBeTruthy();
    await db.supplierInvoice.update({ where: { id: bill.id }, data: { paymentStatus: "PENDING" } });
    expect((await mergeCharges(societyId, input)).error).toMatch(/changé/);
    expect((await review())?.blocked).toMatch(/règlement/);
    await db.supplierInvoice.update({ where: { id: bill.id }, data: { paymentStatus: null } });
    const lot = await db.lot.create({ data: { buildingId, number: "1", lotType: "BUREAUX", area: 30 } });
    const lease = await db.lease.create({ data: { societyId, lotId: lot.id, tenantId: "t", leaseType: "HABITATION",
      startDate: date, endDate: date, baseRentHT: 50, currentRentHT: 50, depositAmount: 50 } });
    const report = await db.chargeRegularization.create({ data: { societyId, leaseId: lease.id, fiscalYear: 2026,
      periodStart: date, periodEnd: date, totalCharges: 486, totalProvisions: 0, balance: 486, isFinalized: true } });
    expect((await review())?.blocked).toMatch(/finalisé/);
    await db.chargeRegularization.update({ where: { id: report.id }, data: { isFinalized: false } });
    input.token = (await review())!.token;
    expect(await mergeCharges(societyId, input)).toEqual({ id: b.id });
    expect((await mergeCharges(societyId, input)).error).toBeTruthy();
    expect(await db.chargeRegularization.count()).toBe(0);
    expect(await db.charge.findMany()).toMatchObject([{ id: b.id, mergedChargeIds: [a.id], invoiceUrl: a.invoiceUrl,
      extraInvoiceUrls: [path], amount: 243, description: a.description, isPaid: true }]);
    expect(await db.supplierInvoice.findUnique({ where: { id: bill.id } })).toMatchObject({ chargeId: b.id, journalEntryId: "ac", status: "VALIDATED" });
    expect((await importChargeInvoice(societyId, doc, source)).error).toMatch(/déjà/);
    const second = await db.document.create({ data: {
      societyId, category: "facture", fileName: "second.pdf", fileUrl: "/original2", storagePath: "documents/s1/charges/second.pdf",
      mimeType: "application/pdf", userTags: [], aiTags: [],
    } });
    const c = await db.charge.create({ data: { ...common, description: "Seconde pièce", invoiceUrl: "/documents?documentId=" + second.id } });
    const conflicting = await db.supplierInvoice.create({ data: { societyId, chargeId: c.id, status: "VALIDATED",
      supplierName: "Service", amountTTC: 243, fileName: "c.pdf", storagePath: path, fileUrl: path } });
    expect((await reviewMerge(db, societyId, [b.id, c.id]))?.blocked).toMatch(/Deux factures/);
    await db.supplierInvoice.delete({ where: { id: conflicting.id } });
    const next = await reviewMerge(db, societyId, [b.id, c.id]);
    expect(await mergeCharges(societyId, { ...input, first: b.id, second: c.id, preferred: b.id, token: next!.token })).toEqual({ id: b.id });
    const files = await getDocuments(societyId);
    expect(files).toHaveLength(2);
    for (const file of files) expect(file).toMatchObject({ linkedCharges: [{ id: b.id }] });
    expect((await deleteDocument(societyId, second.id)).success).toBe(false);
    expect((await deleteDocument(societyId, imported.documentId!)).success).toBe(false);
    expect(await db.auditLog.count({ where: { entityId: b.id, action: "UPDATE" } })).toBe(2);
  } finally { await pg.close(); }
}, 240000);
