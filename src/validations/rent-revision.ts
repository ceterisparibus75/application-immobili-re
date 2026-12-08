import { z } from "zod";

export const validateRevisionSchema = z.object({
  revisionId: z.string().cuid(),
});

function requiredReason(message: string) {
  return z
    .string({ required_error: message, invalid_type_error: message })
    .trim()
    .min(1, message)
    .max(1000, "Le motif ne peut pas dépasser 1000 caractères");
}

export const rejectRevisionSchema = z.object({
  revisionId: z.string().cuid(),
  /** Motif du rejet, obligatoire (conservé sur la révision et dans l'audit) */
  reason: requiredReason("Le motif du rejet est obligatoire"),
});

export const renounceRevisionSchema = z.object({
  revisionId: z.string().cuid(),
  /** Motif de la renonciation, obligatoire (traçabilité de l'échéance consommée) */
  reason: requiredReason("Le motif de la renonciation est obligatoire"),
});

export const recalculateRevisionSchema = z.object({
  revisionId: z.string().cuid(),
});

/**
 * Préparation manuelle d'une révision. Le montant, l'échéance et l'indice
 * sont calculés côté serveur (computeRevisionProposal) : les champs indice
 * transmis par l'écran servent seulement à détecter un aperçu obsolète.
 */
export const createManualRevisionSchema = z.object({
  leaseId: z.string().cuid(),
  /** Date d'effet souhaitée : ne peut pas précéder la date d'effet calculée */
  effectiveDate: z.coerce.date({ errorMap: () => ({ message: "La date d'effet est invalide" }) }).optional(),
  /** Valeur d'indice affichée à l'écran (contrôle d'aperçu obsolète) */
  newIndexValue: z.coerce.number().min(0, "La valeur d'indice doit être positive").optional(),
  /** Trimestre de l'indice affiché, ex. "T3 2025" (contrôle d'aperçu obsolète) */
  newIndexQuarter: z.string().regex(/^T[1-4] \d{4}$/, "Trimestre invalide (format « T3 2025 »)").optional(),
});

export const markRevisionNotifiedSchema = z.object({
  revisionId: z.string().cuid(),
  notifiedAt: z.coerce.date({ errorMap: () => ({ message: "Date de notification invalide" }) }),
  notificationProofId: z.string().cuid().optional().nullable(),
});

export type ValidateRevisionInput = z.infer<typeof validateRevisionSchema>;
export type RejectRevisionInput = z.infer<typeof rejectRevisionSchema>;
export type RenounceRevisionInput = z.infer<typeof renounceRevisionSchema>;
export type CreateManualRevisionInput = Omit<z.input<typeof createManualRevisionSchema>, "effectiveDate"> & {
  effectiveDate?: string | Date;
};
export type MarkRevisionNotifiedInput = Omit<z.input<typeof markRevisionNotifiedSchema>, "notifiedAt"> & {
  notifiedAt: string | Date;
};
