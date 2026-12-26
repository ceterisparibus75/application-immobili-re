// @vitest-environment node
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { reserveSinglePayment } from "./bank-reconciliation-shared";

let pg: PgliteDatabase;
const row = { id: "v", amount: 500, journalEntryId: null };
beforeAll(async () => {
  pg = await createPgliteDatabase();
  const db = pg.prisma;
  const date = new Date("2026-01-02");
  await db.invoice.create({ data: {
    id: "i", societyId: "s", tenantId: "t", invoiceType: "APPEL_LOYER",
    issueDate: date, dueDate: date, totalHT: 500, totalVAT: 0, totalTTC: 500, status: "ENVOYEE",
  } });
  await db.payment.createMany({ data: ["p", "q"].map(id => ({ id, invoiceId: "i", amount: 500, paidAt: date })) });
  await db.bankTransaction.create({ data: { ...row, bankAccountId: "a", transactionDate: date, label: "Virement" } });
  await db.bankTransaction.create({ data: { ...row, id: "partial", bankAccountId: "a", transactionDate: date, label: "Partiel" } });
  await db.tenantBalanceAdjustment.create({ data: { societyId: "s", tenantId: "t", label: "Reprise",
    amount: 0.01, dueDate: date, isReconciled: true, reconciledBankTransactionId: "partial" } });
}, 240_000);
afterAll(async () => { await pg?.close(); });

it("annule la réservation avec son écriture et ne rapproche le règlement qu’une fois", async () => {
  const db = pg.prisma;
  await expect(db.$transaction(async tx => {
    await reserveSinglePayment(tx, "s", row, "p", 500, "i");
    throw new Error("Échec simulé du journal");
  })).rejects.toThrow("Échec simulé");
  const reserve = () => db.$transaction(tx => reserveSinglePayment(tx, "s", row, "p", 500, "i"));
  await reserve();
  await expect(reserve()).rejects.toThrow("Règlement déjà rapproché");
});

it("refuse toute reprise existante, un changement de montant et un autre périmètre", async () => {
  const db = pg.prisma;
  await expect(db.$transaction(tx => reserveSinglePayment(tx, "s", { ...row, id: "partial" }, "q", 500, "i")))
    .rejects.toThrow("Virement déjà affecté");
  await expect(db.$transaction(tx => reserveSinglePayment(tx, "s", row, "q", 499, "i")))
    .rejects.toThrow("Règlement déjà rapproché ou modifié");
  await expect(db.$transaction(tx => reserveSinglePayment(tx, "autre", row, "q", 500, "i")))
    .rejects.toThrow("Règlement déjà rapproché ou modifié");
  expect(await db.payment.findUnique({ where: { id: "q" } })).toMatchObject({ isReconciled: false });
});
