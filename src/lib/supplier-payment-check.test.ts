// @vitest-environment node
import { it, expect } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import {
  paymentRisk,
  guardPayment,
  sameBill,
  PaymentConflict,
} from "./supplier-payment-check";
const bill = {
  id: "inv",
  amountTTC: 120.01,
  invoiceDate: new Date("2026-04-24T00:00:00Z"),
  invoiceNumber: "FA99887766",
  supplierName: "TESTALPHA SAS",
  supplierSiret: null,
  currency: "EUR",
};
it("reconnaît une variante mais distingue les établissements", () => {
  expect(
    sameBill(bill, {
      ...bill,
      supplierName: "Testalpha",
      invoiceNumber: "FA-99887766",
    }),
  ).toBe(true);
  expect(
    sameBill(
      { ...bill, supplierSiret: "11111111111111" },
      { ...bill, supplierSiret: "22222222222222" },
    ),
  ).toBe(false);
});
it("préproduction PostgreSQL isolée, doublon fournisseur, acompte et révision du contrôle bancaire", async () => {
  const pg = await createPgliteDatabase();
  try {
    const db = pg.prisma;
    await db.society.create({
      data: {
        id: "s",
        name: "Exemple",
        addressLine1: "Test",
        city: "Lyon",
        postalCode: "69001",
        legalForm: "SCI",
        taxRegime: "IS",
        vatRegime: "TVA",
      },
    });
    const bank = await db.bankAccount.create({
      data: {
        societyId: "s",
        bankName: "Test",
        accountName: "Test",
        ibanEncrypted: "fixture",
      },
    });
    const debit = (amount: number, reference: string | null = null) =>
      db.bankTransaction.create({
        data: {
          bankAccountId: bank.id,
          amount,
          reference,
          label: "TESTALPHA ALU",
          transactionDate: new Date("2026-09-10"),
        },
      });
    const check = (token?: string) =>
      db.$transaction((tx) => guardPayment(tx, "s", bill, token));
    await debit(-40.02);
    await debit(-79.99);
    expect(await paymentRisk(db, "other", bill)).toBeNull();
    const first = await paymentRisk(db, "s", bill);
    expect(first?.kind).toBe("possible");
    await expect(check()).rejects.toBeInstanceOf(PaymentConflict);
    await check(first?.token);
    await debit(-79.99);
    await expect(check(first?.token)).rejects.toBeInstanceOf(PaymentConflict);
    await debit(-40.02, "FA-99887766");
    expect((await paymentRisk(db, "s", bill))?.kind).toBe("partial");
    await debit(-79.99, "FA99887766");
    expect((await paymentRisk(db, "s", bill))?.kind).toBe("reference");
    await db.supplierInvoice.create({
      data: {
        ...bill,
        id: "second",
        societyId: "s",
        paymentStatus: "PENDING",
        status: "VALIDATED",
        fileName: "test.pdf",
        fileUrl: "fixture",
        storagePath: "fixture",
      },
    });
    expect((await paymentRisk(db, "s", bill))?.kind).toBe("duplicate");
    await expect(check(first?.token)).rejects.toBeInstanceOf(PaymentConflict);
  } finally {
    await pg.close();
  }
}, 90000);
