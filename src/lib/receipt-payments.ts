import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Règlements d'une quittance (décision du 15/12/2026).
 *
 * Une quittance est un reçu : elle ne porte plus de paiement propre (l'ancienne
 * copie du paiement de l'appel de loyer doublait toute somme brute des
 * paiements). Montant et date de règlement se lisent sur l'appel de loyer
 * qu'elle constate — même société, même locataire, même bail, même période (`periodStart`
 * / `periodEnd`), type `APPEL_LOYER`, ni brouillon ni annulé.
 *
 * Fenêtre de transition : tant que `scripts/20261216_quittances_sans_paiement.sql`
 * n'a pas été exécuté, une quittance peut encore avoir son paiement copié. Ordre
 * de lecture : paiements de l'appel de loyer → paiement propre (ancien) → une
 * ligne reconstituée (date de règlement = `dueDate` de la quittance, montant =
 * son total), pour qu'un reçu imprime toujours son règlement.
 */

export type ReceiptPayment = { paidAt: Date; method: string | null; amount: number };

type PaymentLike = { paidAt: Date | string; method?: string | null; amount: number };

export type ReceiptLike = {
  societyId: string;
  tenantId: string;
  leaseId: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  totalTTC: number;
  /** Date de règlement constatée (posée à la génération : date du paiement de l'appel). */
  dueDate: Date;
  payments?: PaymentLike[] | null;
};

/** Filtre de l'appel de loyer constaté par une quittance (société obligatoire). */
export function rentCallForReceiptWhere(receipt: Pick<ReceiptLike, "societyId" | "tenantId" | "leaseId" | "periodStart" | "periodEnd">): Prisma.InvoiceWhereInput {
  if (!receipt.societyId) throw new Error("rentCallForReceiptWhere : société obligatoire");
  return {
    societyId: receipt.societyId,
    tenantId: receipt.tenantId,
    leaseId: receipt.leaseId ?? null,
    invoiceType: "APPEL_LOYER",
    periodStart: receipt.periodStart,
    periodEnd: receipt.periodEnd,
    status: { notIn: ["BROUILLON", "ANNULEE"] },
  };
}

function normalize(payments: PaymentLike[]): ReceiptPayment[] {
  return [...payments]
    .map((p) => ({ paidAt: new Date(p.paidAt), method: p.method ?? null, amount: p.amount }))
    .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
}

/** Règlements à imprimer sur une quittance (pur). */
export function receiptPayments(receipt: ReceiptLike, rentCallPayments: PaymentLike[] | null | undefined): ReceiptPayment[] {
  if (rentCallPayments && rentCallPayments.length > 0) return normalize(rentCallPayments);
  if (receipt.payments && receipt.payments.length > 0) return normalize(receipt.payments);
  return [{ paidAt: new Date(receipt.dueDate), method: null, amount: receipt.totalTTC }];
}

/** Date de règlement constatée : dernier règlement (celui qui solde l'appel). */
export function receiptPaidAt(payments: ReceiptPayment[]): Date | null {
  return payments.length > 0 ? payments[payments.length - 1]!.paidAt : null;
}

/** Charge l'appel de loyer constaté et rend les règlements de la quittance. */
export async function loadReceiptPayments(receipt: ReceiptLike): Promise<ReceiptPayment[]> {
  const rentCall = await prisma.invoice.findFirst({
    where: rentCallForReceiptWhere(receipt),
    select: { payments: { select: { paidAt: true, method: true, amount: true }, orderBy: { paidAt: "asc" } } },
    orderBy: { issueDate: "asc" },
  });
  return receiptPayments(receipt, rentCall?.payments ?? null);
}
