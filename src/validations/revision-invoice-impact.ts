import { z } from "zod";

export const revisionInvoiceImpactSchema = z.object({
  revisionId: z.string().cuid(),
});

export const recalculateDraftsForRevisionSchema = z.object({
  revisionId: z.string().cuid(),
  invoiceIds: z
    .array(z.string().cuid())
    .min(1, "Sélectionnez au moins un brouillon")
    .max(200, "Trop de factures sélectionnées"),
});

export type RevisionInvoiceImpactInput = z.infer<typeof revisionInvoiceImpactSchema>;
export type RecalculateDraftsForRevisionInput = z.infer<typeof recalculateDraftsForRevisionSchema>;
