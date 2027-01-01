import { z } from "zod";

/**
 * Validateurs des actions de la file « À traiter » (src/actions/work-items.ts).
 * WQ-10 (revue adversariale du 26/12/2026) : le schéma zod ne fait que borner
 * la taille ; la FORME de la clé est validée par parseItemKey
 * (src/lib/work-queue.ts), seule autorité — un schéma plus strict que la
 * logique métier créerait des faux positifs sur des identifiants légitimes.
 * La preuve en base (proveWorkItemInSociety) achève la défense en profondeur.
 */

const itemKeyField = z
  .string()
  .min(1, "Clé d'item requise")
  .max(200, "Clé d'item trop longue");

export const workItemStateSchema = z.object({
  ticketRevision: z.string().max(512).optional(),
  itemKey: itemKeyField,
  action: z.enum(["done", "ignore", "reopen"]),
  reason: z.string().max(500, "Motif trop long (500 caractères max)").optional(),
});

export const workItemAssignSchema = z.object({
  itemKey: itemKeyField,
  expectedAssignmentId: z.string().min(1).max(100).nullable(),
  /** null = retirer l'assignation. */
  assigneeId: z.string().min(1).max(100).nullable(),
});

export type WorkItemStateInput = z.infer<typeof workItemStateSchema>;
export type WorkItemAssignInput = z.infer<typeof workItemAssignSchema>;
