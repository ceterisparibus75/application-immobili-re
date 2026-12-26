import type { Prisma } from "@/generated/prisma/client";

const sendStatuses = ["VALIDEE", "EN_ATTENTE"] as const;

export function needsSending(row: { status: string; sentAt: Date | null; invoiceType: string }) {
  return row.sentAt === null && row.invoiceType !== "QUITTANCE" &&
    sendStatuses.some(status => status === row.status);
}

export function invoicesToSendWhere(societyId: string): Prisma.InvoiceWhereInput {
  return {
    societyId,
    invoiceType: { not: "QUITTANCE" },
    status: { in: [...sendStatuses] },
    sentAt: null,
  };
}

export const deliveryFailureStatuses = ["BOUNCED", "COMPLAINED", "FAILED"] as const;
