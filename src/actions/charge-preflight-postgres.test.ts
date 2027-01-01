// @vitest-environment node
import { it, expect, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { chargeRefusal, checkChargeDraft, checkCharges } from "@/lib/charge-preflight";
import { finalizeChargeReport } from "./charge-mutations";
import { saveChargeControl } from "./charge-preflight";

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-society", () => ({ UnauthenticatedActionError: class extends Error {}, requireSocietyActionContext: async () => ({ userId: "u" }) }));

it("contrôle les pièces, preuves, changements concurrents et retraits avant émission", async () => {
  const pg = await createPgliteDatabase();
  const db = pg.prisma;
  state.prisma = db;
  try {
    const societyId = "s", leaseId = "l", tenantId = "t", buildingId = "b";
    const periodStart = new Date("2022-01-01"), periodEnd = new Date("2022-12-31");
    const scope = { societyId, leaseId, periodStart, periodEnd };
    await db.building.create({ data: {
      id: buildingId, societyId, name: "Résidence", buildingType: "BUREAU", addressLine1: "2 rue Test", postalCode: "75001", city: "Paris",
    } });
    await db.lot.create({ data: { id: "lot", buildingId, number: "1", lotType: "BUREAUX", area: 50 } });
    await db.lease.create({ data: {
      id: leaseId, societyId, lotId: "lot", tenantId, leaseType: "HABITATION", vatApplicable: false, startDate: periodStart,
      endDate: periodEnd, baseRentHT: 500, currentRentHT: 500, depositAmount: 500,
    } });
    await db.chargeCategory.create({ data: { id: "cat", societyId, buildingId, name: "Eau", nature: "RECUPERABLE" } });
    await db.charge.create({ data: {
      id: "c", societyId, buildingId, amount: 100, date: periodEnd, periodStart, periodEnd, categoryId: "cat", description: "Eau",
    } });
    await db.chargeRegularization.create({ data: {
      id: "r", ...scope, isFinalized: false, fiscalYear: 2022,
      totalCharges: 100, totalProvisions: 50, balance: 50,
      details: { buildingId, categories: [{ categoryName: "Eau", totalAmount: 100, tenantShare: 100, sourceIds: ["c"] }] },
    } });
    const load = () => db.chargeRegularization.findFirstOrThrow({
      where: { id: "r" }, include: { lease: { include: { lot: { include: { building: true } } } } },
    });
    const check = async () => (await checkCharges(db, societyId, [await load()])).get("r")!;
    expect((await check()).errors.join()).toContain("justificatif");
    expect((await finalizeChargeReport(societyId, "r")).error).toContain("justificatif");
    expect((await load()).isFinalized).toBe(false);
    const file = { fileName: "piece.pdf", fileUrl: "/original", storagePath: "documents/s/piece.pdf", userTags: [], aiTags: [] };
    await db.document.create({ data: { ...file, id: "other", societyId: "other", buildingId } });
    await db.document.create({ data: { ...file, id: "facture", societyId, buildingId,
      fullText: "Facture eau du 01/01/2022 au 31/12/2022. Total TTC 100,00 €" } });
    await db.document.create({ data: { ...file, id: "bail", leaseId, societyId, category: "bail",
      storagePath: "leases/s/123_bail.pdf", fullText: "Provisions sur charges. L’eau est à la charge du locataire." } });
    await db.document.create({ data: { ...file, id: "preuve", storagePath: "documents/s/preuve.pdf", societyId, leaseId } });
    const save = (doc: string) => saveChargeControl(societyId, "r", {
      version: 0, renditions: [], documents: [{ chargeId: "c", documentId: doc }],
    });
    expect((await save("other")).error).toContain("immeuble");
    expect((await save("/documents?documentId=facture")).error).toBe("");
    expect((await save("facture")).error).toContain("modifié");
    const before = await db.document.findUniqueOrThrow({ where: { id: "bail" } });
    for (const fullText of ["Bail sans charges.", "Charges au forfait.", "Forfait de charges. Provisions sur charges."]) {
      await db.document.update({ where: { id: "bail" }, data: { fullText } });
      const refusal = await finalizeChargeReport(societyId, "r");
      expect(refusal.error).toBeTruthy();
      expect((await load()).isFinalized).toBe(false);
      expect(await db.invoice.count()).toBe(0);
    }
    await db.document.update({ where: { id: "bail" }, data: { fullText: before.fullText } });
    expect((await finalizeChargeReport(societyId, "r")).success).toBe(true);
    await db.chargeRegularization.update({ where: { id: "r" }, data: { finalizedAt: new Date("2023-01-01") } });
    expect(await chargeRefusal(db, societyId, await load(), false)).toBe("");
    expect(await chargeRefusal(db, societyId, await load(), true)).toContain("livraison");
    const deliveredAt = new Date("2023-02-01");
    await db.chargeStatementDelivery.create({ data: {
      id: "mail", ...scope, tenantId, regularizationId: "r", fiscalYear: 2022, balance: 50, recipientEmail: "a@example.test",
      recipientName: "A", status: "FAILED", pdfSha256: "hash", pdfSizeBytes: 1200, createdAt: deliveredAt, deliveredAt,
    } });
    expect((await check()).hold).toContain("livraison");
    await db.chargeStatementDelivery.update({ where: { id: "mail" }, data: { status: "DELIVERED" } });
    expect((await check()).hold).toBe("");
    await db.chargeStatementDelivery.update({ where: { id: "mail" }, data: { status: "BOUNCED" } });
    expect((await check()).hold).toContain("livraison");
    const external = (day: string) => saveChargeControl(societyId, "r", {
      version: 1, renditions: [], documents: [], external: { day, documentId: "preuve" },
    });
    expect((await external("2022-12-25")).error).toContain("finalisation");
    expect((await external("2023-03-01")).error).toBe("");
    expect((await check()).hold).toBe("");
    await db.invoice.create({ data: {
      ...scope, tenantId, id: "draft", invoiceType: "REGULARISATION_CHARGES", status: "BROUILLON", issueDate: periodEnd,
      dueDate: periodEnd, totalHT: 50, totalVAT: 0, totalTTC: 50,
    } });
    await checkChargeDraft(db, societyId, "draft");
    await db.invoice.update({ where: { id: "draft" }, data: { totalTTC: 50.01 } });
    await expect(checkChargeDraft(db, societyId, "draft")).rejects.toThrow("montants");
    await db.invoice.update({ where: { id: "draft" }, data: { totalTTC: 50, tenantId: "autre" } });
    await expect(checkChargeDraft(db, societyId, "draft")).rejects.toThrow("titulaire");
    await db.invoice.update({ where: { id: "draft" }, data: { tenantId, invoiceType: "AVOIR" } });
    await expect(checkChargeDraft(db, societyId, "draft")).rejects.toThrow("type");
    await db.invoice.update({ where: { id: "draft" }, data: { invoiceType: "REGULARISATION_CHARGES" } });
    await db.document.update({ where: { id: "preuve" }, data: { deletedAt: new Date() } });
    await expect(checkChargeDraft(db, societyId, "draft")).rejects.toThrow("livraison");
    expect(await saveChargeControl(societyId, "r", { version: 2, renditions: [], documents: [], remove: ["c"] })).toEqual({ error: "" });
    expect((await check()).errors.join()).toContain("justificatif");
    expect(await saveChargeControl(societyId, "r", { version: 3, renditions: [], documents: [{ chargeId: "c", documentId: "facture" }] })).toEqual({ error: "" });
    expect((await check()).errors).toEqual([]);
    // Deux baux du même immeuble, même justificatif, imputations opposées.
    await db.document.create({ data: { ...file, id: "autre-bail", leaseId: "l2", societyId, category: "bail",
      storagePath: "documents/s/bail2.pdf", fullText: "L’eau demeure à la charge du bailleur." } });
    const first = await load();
    const pair = await checkCharges(db, societyId, [first, { ...first, id: "r2", leaseId: "l2" }]);
    expect(pair.get("r")?.errors).toEqual([]);
    expect(pair.get("r2")?.errors.join()).toContain("bailleur");
    expect(pair.get("r2")?.contracts).toEqual(["autre-bail"]);
    await db.charge.create({ data: {
      id: "c2", societyId, buildingId, amount: 100, date: periodEnd, periodStart, periodEnd, categoryId: "cat",
      description: "Eau bis", invoiceUrl: "/documents?documentId=facture",
    } });
    const duplicate = await checkCharges(db, societyId, [{ ...first, totalCharges: 200, details: {
      ...(first.details as object), categories: [{ categoryName: "Eau", tenantShare: 200, totalAmount: 200 }],
    } }]);
    expect(duplicate.get("r")?.content.every(c => c.doubts.join().includes("doublon"))).toBe(true);
    expect(duplicate.get("r")?.content).toHaveLength(2);
    await db.charge.delete({ where: { id: "c2" } });
    // Une lecture incertaine exige un motif. Ni une clé forgée ni une ancienne version ne suffisent.
    await db.document.update({ where: { id: "facture" }, data: { fullText: null } });
    const issue = (await check()).content[0];
    expect(issue.resolved).toBe(false);
    const decide = (key: string, version: number) => saveChargeControl(societyId, "r", {
      version, documents: [], renditions: [], decisions: [{ key, reason: "Facture p. 1 · eau 100 € TTC pour 2022, bail article 5" }],
    });
    expect((await decide("0".repeat(64), 4)).error).toContain("modifié");
    expect(await decide(issue.key, 4)).toEqual({ error: "" });
    expect((await check()).errors).toEqual([]);
    await db.document.create({ data: { ...file, id: "new", versionOf: "facture", versionNumber: 2, societyId,
      buildingId, storagePath: "documents/s/new.pdf", fullText: "Facture eau du 01/01/2022 au 31/12/2022. Total TTC 300 €" } });
    expect((await check()).content[0].resolved).toBe(false);
    expect((await decide(issue.key, 5)).error).toContain("modifié");
    await db.document.create({ data: { ...file, id: "am", category: "avenant", storagePath: "documents/s/am.pdf",
      leaseId, societyId, fullText: "L’eau est à la charge du bailleur." } });
    await db.leaseAmendment.create({ data: { id: "change", leaseId, documentId: "am", amendmentNumber: 1,
      description: "Charges", amendmentType: "AVENANT_DIVERS", effectiveDate: new Date("2023-01-01") } });
    expect((await check()).contracts).not.toContain("am");
    await db.leaseAmendment.update({ where: { id: "change" }, data: { effectiveDate: periodStart } });
    const stopped = (await check()).content[0];
    expect(stopped.blocks.join()).toContain("bailleur");
    expect((await decide(stopped.key, 5)).error).toContain("modifié");
    await db.document.update({ where: { id: "facture" }, data: { deletedAt: new Date() } });
    await expect(checkChargeDraft(db, societyId, "draft")).rejects.toThrow("justificatif");
    await db.charge.update({ where: { id: "c" }, data: { amount: 200 } });
    expect((await check()).errors.join()).toContain("modifiées");
  } finally { await pg.close(); }
}, 120000);
