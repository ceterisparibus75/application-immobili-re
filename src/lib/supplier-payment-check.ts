import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
type Bill = {
  id: string;
  supplierName: string | null;
  supplierSiret: string | null;
  invoiceNumber: string | null;
  invoiceDate: Date | null;
  amountTTC: number | null;
  currency: string;
};
type Vendor = Pick<Bill, "supplierName" | "supplierSiret" | "invoiceNumber">;
const words = (s: string | null): string[] =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .match(/[A-Z0-9]+/g) ?? [];
const clean = (s: string | null) => words(s).join("");
const vendor = (s: string | null) =>
  words(s).filter(
    (w) =>
      ![
        "SARL",
        "SAS",
        "SASU",
        "EURL",
        "SCI",
        "SA",
        "SOCIETE",
        "GROUPE",
      ].includes(w),
  );
export function sameBill(a: Vendor, b: Vendor) {
  if (
    !clean(a.invoiceNumber) ||
    clean(a.invoiceNumber) !== clean(b.invoiceNumber)
  )
    return false;
  const x = clean(a.supplierSiret),
    y = clean(b.supplierSiret);
  if (/^\d{14}$/.test(x) && /^\d{14}$/.test(y)) return x === y;
  const name = vendor(a.supplierName).join("");
  return !!name && name === vendor(b.supplierName).join("");
}
type Risk = {
  kind: "duplicate" | "reference" | "partial" | "possible";
  token?: string;
};
export async function paymentRisk(
  tx: Prisma.TransactionClient,
  societyId: string,
  b: Bill,
): Promise<Risk | null> {
  const ref = clean(b.invoiceNumber);
  let after = "";
  while (ref) {
    const prior = await tx.supplierInvoice.findMany({
      where: {
        societyId,
        id: { not: b.id, gt: after },
        invoiceNumber: { not: null },
        OR: [
          { status: "PAID" },
          { paymentStatus: { in: ["SUBMITTED", "CONFIRMED", "PENDING"] } },
          { charge: { societyId, isPaid: true } },
        ],
      },
      select: {
        id: true,
        invoiceNumber: true,
        supplierName: true,
        supplierSiret: true,
      },
      orderBy: { id: "asc" },
      take: 500,
    });
    if (prior.some((row) => sameBill(b, row))) return { kind: "duplicate" };
    if (prior.length < 500) break;
    after = prior[prior.length - 1].id;
  }
  const name = vendor(b.supplierName);
  if (
    !b.invoiceDate ||
    !name.length ||
    b.currency !== "EUR" ||
    !b.amountTTC ||
    b.amountTTC <= 0
  )
    return null;
  const digest = createHash("sha256").update(
    JSON.stringify([societyId, b.id, ref, name, b.amountTTC, b.invoiceDate]),
  );
  const due = Math.round(b.amountTTC * 100);
  let referenced = 0,
    similar = 0;
  after = "";
  for (;;) {
    const debits = await tx.bankTransaction.findMany({
      where: {
        id: { gt: after },
        bankAccount: { societyId },
        amount: { lt: 0 },
        transactionDate: { gte: b.invoiceDate },
      },
      select: { id: true, amount: true, label: true, reference: true },
      orderBy: { id: "asc" },
      take: 500,
    });
    for (const row of debits) {
      const tokens = words(row.label + " " + (row.reference ?? ""));
      if (!name.every((w) => tokens.includes(w))) continue;
      digest.update(JSON.stringify(row));
      const cents = Math.round(-100 * row.amount);
      similar += cents;
      if (
        ref.length >= 5 &&
        /\d/.test(ref) &&
        tokens.some((_, i) => {
          let text = "";
          for (let j = i; j < tokens.length && text.length < ref.length; j++)
            text += tokens[j];
          return text === ref;
        })
      )
        referenced += cents;
    }
    if (debits.length < 500) break;
    after = debits[debits.length - 1].id;
  }
  if (referenced >= due) return { kind: "reference" };
  if (referenced > 0) return { kind: "partial" };
  return similar > 0 ? { kind: "possible", token: digest.digest("hex") } : null;
}
export class PaymentConflict extends Error {}
export async function guardPayment(
  tx: Prisma.TransactionClient,
  societyId: string,
  b: Bill,
  review?: string | null,
) {
  // Separate statement: the following READ COMMITTED query sees the previous reservation.
  await tx.$queryRaw`SELECT id FROM "Society" WHERE id=${societyId} FOR NO KEY UPDATE`;
  const risk = await paymentRisk(tx, societyId, b);
  if (!risk) return;
  if (risk.kind === "possible") {
    if (review && review === risk.token) return;
    throw new PaymentConflict(
      "Débits du même fournisseur. Actualisez la facture puis vérifiez les mouvements avant de confirmer.",
    );
  }
  if (risk.kind === "partial")
    throw new PaymentConflict(
      "Acompte possible sur cette référence. Rapprochez le débit et vérifiez le solde avant tout règlement.",
    );
  throw new PaymentConflict(
    "Paiement suspendu. Cette référence fournisseur apparaît déjà dans les règlements ou en banque. Vérifiez le rapprochement.",
  );
}
