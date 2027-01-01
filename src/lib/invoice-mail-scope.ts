const kinds = ["Invoice", "INVOICE", "RECEIPT"];

export function isDocumentMail(context?: { entityType: string; societyId?: string | null; invoiceId?: string | null } | null) {
  return Boolean(context?.societyId && context.invoiceId && kinds.includes(context.entityType));
}

export function pendingDocument(societyId: string, invoiceId: string) {
  return { societyId, invoiceId, entityType: { in: kinds }, status: { in: ["SENDING" as const, "DELIVERY_DELAYED" as const] } };
}
