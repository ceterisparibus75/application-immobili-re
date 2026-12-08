import { z } from "zod";

export const INSEE_SYNC_INDEX_TYPES = ["IRL", "ILC", "ILAT", "ICC"] as const;

/**
 * Acceptation forcée d'une valeur INSEE bloquée par le contrôle de
 * vraisemblance (valeur corrigée a posteriori ou variation > 10 %).
 * `receivedValue` est la valeur vue par l'utilisateur : elle n'est appliquée
 * que si l'INSEE renvoie exactement cette valeur.
 */
export const acceptInseeAnomalySchema = z.object({
  indexType: z.enum(INSEE_SYNC_INDEX_TYPES, { errorMap: () => ({ message: "Indice invalide" }) }),
  year: z.number().int().min(1950).max(2100),
  quarter: z.number().int().min(1).max(4),
  receivedValue: z.number().positive("Valeur invalide"),
  /** Confirmation explicite de l'utilisateur (case à cocher du dialogue) */
  confirmed: z.literal(true, { errorMap: () => ({ message: "Confirmation explicite requise" }) }),
});

export type AcceptInseeAnomalyInput = z.infer<typeof acceptInseeAnomalySchema>;
