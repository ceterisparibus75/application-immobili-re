import type { LeaseStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons (couleur sémantique) des statuts de bail — source unique pour la
 * liste des baux, la fiche bail, la fiche locataire et l'espace propriétaire.
 */
export const LEASE_STATUS_LABELS: Record<LeaseStatus, string> = {
  EN_COURS: "En cours",
  RESILIE: "Résilié",
  RENOUVELE: "Renouvelé",
  EN_NEGOCIATION: "En négociation",
  CONTENTIEUX: "Contentieux",
};

export const LEASE_STATUS_TONES: Record<LeaseStatus, StatusTone> = {
  EN_COURS: "success",
  RESILIE: "neutral",
  RENOUVELE: "info",
  EN_NEGOCIATION: "warning",
  CONTENTIEUX: "danger",
};

/** Variante de `Badge` = ton du statut (alias conservé pour les appels existants). */
export type LeaseStatusVariant = StatusTone;
export const LEASE_STATUS_VARIANTS: Record<LeaseStatus, LeaseStatusVariant> = LEASE_STATUS_TONES;

/** Libellé unique du champ « terme » d'un bail (à échoir / échu). */
export const BILLING_TERM_LABEL = "Terme de facturation";

export const BILLING_TERM_OPTIONS: { value: "A_ECHOIR" | "ECHU"; label: string }[] = [
  { value: "A_ECHOIR", label: "Terme à échoir (début de période)" },
  { value: "ECHU", label: "Terme échu (fin de période)" },
];
