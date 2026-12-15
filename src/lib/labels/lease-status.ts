import type { LeaseStatus } from "@/generated/prisma/client";

/**
 * Libellés et variantes de badge des statuts de bail — source unique pour la
 * liste des baux et la fiche bail.
 */
export const LEASE_STATUS_LABELS: Record<LeaseStatus, string> = {
  EN_COURS: "En cours",
  RESILIE: "Résilié",
  RENOUVELE: "Renouvelé",
  EN_NEGOCIATION: "En négociation",
  CONTENTIEUX: "Contentieux",
};

export type LeaseStatusVariant = "success" | "secondary" | "warning" | "destructive" | "default";

export const LEASE_STATUS_VARIANTS: Record<LeaseStatus, LeaseStatusVariant> = {
  EN_COURS: "success",
  RESILIE: "secondary",
  RENOUVELE: "default",
  EN_NEGOCIATION: "warning",
  CONTENTIEUX: "destructive",
};

/** Libellé unique du champ « terme » d'un bail (à échoir / échu). */
export const BILLING_TERM_LABEL = "Terme de facturation";

export const BILLING_TERM_OPTIONS: { value: "A_ECHOIR" | "ECHU"; label: string }[] = [
  { value: "A_ECHOIR", label: "Terme à échoir (début de période)" },
  { value: "ECHU", label: "Terme échu (fin de période)" },
];
