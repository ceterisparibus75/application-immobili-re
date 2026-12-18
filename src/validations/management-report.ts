import { z } from "zod";

export const createManagementReportSchema = z.object({
  leaseId: z.string().cuid(),
  periodStart: z.string().min(1, "La date de début est requise"),
  periodEnd: z.string().min(1, "La date de fin est requise"),
  grossRent: z.coerce.number().min(0, "Le loyer brut doit être positif"),
  chargesAmount: z.coerce.number().min(0).optional().nullable(),
  feeAmountHT: z.coerce.number().min(0, "Les honoraires HT sont requis"),
  feeAmountTTC: z.coerce.number().min(0, "Les honoraires TTC sont requis"),
  // Négatif accepté, comme à l'import : l'agence a gardé plus que le loyer
  // (travaux, honoraires) et le propriétaire lui doit la différence.
  netTransfer: z.coerce.number({ invalid_type_error: "Le montant net est requis" }).finite("Le montant net est requis"),
  notes: z.string().max(5000).optional().nullable(),
});

export const updateManagementReportSchema = createManagementReportSchema
  .partial()
  .extend({
    id: z.string().cuid(),
  });

export type CreateManagementReportInput = z.infer<typeof createManagementReportSchema>;
export type UpdateManagementReportInput = z.infer<typeof updateManagementReportSchema>;

/**
 * Saisie des champs d'un compte rendu importé avant sa confirmation (A575) :
 * chaque champ fourni remplace la valeur lue par l'IA et devient « saisi ».
 * Dates au format AAAA-MM-JJ.
 */
const reportDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format AAAA-MM-JJ");
export const completeManagementReportSchema = z
  .object({
    periodStart: reportDate.optional(),
    periodEnd: reportDate.optional(),
    grossRent: z.coerce.number().min(0, "Le loyer brut doit être positif").optional(),
    chargesAmount: z.coerce.number().min(0, "Les charges doivent être positives").optional().nullable(),
    feeAmountHT: z.coerce.number().min(0, "Les honoraires HT doivent être positifs").optional(),
    feeAmountTTC: z.coerce.number().min(0, "Les honoraires TTC doivent être positifs").optional(),
    // Virement net négatif admis : somme due à l'agence (honoraires supérieurs au loyer encaissé).
    netTransfer: z.coerce.number().optional(),
  })
  .strict();

export type CompleteManagementReportInput = z.infer<typeof completeManagementReportSchema>;
