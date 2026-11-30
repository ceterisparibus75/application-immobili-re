import { z } from "zod";

export const validateRevisionSchema = z.object({
  revisionId: z.string().cuid(),
});

export const rejectRevisionSchema = z.object({
  revisionId: z.string().cuid(),
});

export const createManualRevisionSchema = z.object({
  leaseId: z.string().cuid(),
  effectiveDate: z.string().min(1, "La date d'effet est requise"),
  newIndexValue: z.coerce.number().min(0, "La valeur d'indice doit être positive"),
  /** Trimestre de l'indice appliqué, ex. "T3 2025" (recommandé) */
  newIndexQuarter: z.string().regex(/^T[1-4] \d{4}$/).optional(),
});

export type ValidateRevisionInput = z.infer<typeof validateRevisionSchema>;
export type RejectRevisionInput = z.infer<typeof rejectRevisionSchema>;
export type CreateManualRevisionInput = z.infer<typeof createManualRevisionSchema>;
