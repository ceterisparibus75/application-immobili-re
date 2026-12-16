import { z } from "zod";

export const REVISION_LIST_STATUSES = ["PROPOSEE", "VALIDEE", "REJETEE", "RENONCEE"] as const;

/** Simulateur d'indexation de la fiche bail. */
export const rentSimulationSchema = z.object({
  leaseId: z.string().cuid(),
  years: z.coerce.number().int().min(1, "1 an minimum").max(9, "9 ans maximum").default(3),
  /**
   * Hypothèse de variation annuelle (%) ; absente → moyenne des variations annuelles
   * réellement disponibles de l'indice, trois au plus (A544 : nombre affiché).
   */
  annualVariationPct: z.coerce.number().min(-20, "Variation trop faible").max(30, "Variation trop élevée").optional().nullable(),
  /** Valeur locative en cas de déplafonnement (lissage informatif) */
  uncappedTargetRentHT: z.coerce.number().positive().optional().nullable(),
});

export const revisionListFilterSchema = z.object({
  statuses: z.array(z.enum(REVISION_LIST_STATUSES)).optional(),
  leaseId: z.string().cuid().optional(),
  /** Révisions ciblées (suivi de /baux/revisions : propositions et révisions à notifier) */
  ids: z.array(z.string().cuid()).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export type RentSimulationRequest = z.input<typeof rentSimulationSchema>;
export type RevisionListFilter = z.input<typeof revisionListFilterSchema>;
