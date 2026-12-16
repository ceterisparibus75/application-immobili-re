import type { InvoiceStatus, LeaseStatus } from "@/generated/prisma/client";

/**
 * Valeurs de filtre acceptées par l'API publique, alignées sur les énumérations
 * Prisma (le typage `satisfies` casse la compilation si une valeur disparaît du
 * schéma) et reprises telles quelles dans `src/lib/openapi.ts`.
 */
export const LEASE_STATUSES = ["EN_COURS", "RESILIE", "RENOUVELE", "EN_NEGOCIATION", "CONTENTIEUX"] as const satisfies readonly LeaseStatus[];

export const INVOICE_STATUSES = [
  "BROUILLON",
  "EN_ATTENTE",
  "VALIDEE",
  "ENVOYEE",
  "RELANCEE",
  "PARTIELLEMENT_PAYE",
  "PAYE",
  "EN_RETARD",
  "LITIGIEUX",
  "IRRECOUVRABLE",
  "ANNULEE",
] as const satisfies readonly InvoiceStatus[];
