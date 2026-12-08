// Libellés et catégories du suivi de l'indexation — module sans dépendance
// serveur, importable par les composants client.

import type { IndexationRegime } from "@/generated/prisma/client";

export const PAYMENT_FREQUENCY_LABELS: Record<string, string> = {
  MENSUEL: "mensuel",
  TRIMESTRIEL: "trimestriel",
  SEMESTRIEL: "semestriel",
  ANNUEL: "annuel",
};

export const REGIME_LABELS: Record<IndexationRegime, string> = {
  LOI_1989: "Loi 1989 (habitation)",
  ECHELLE_MOBILE: "Échelle mobile",
  REVISION_TRIENNALE: "Révision triennale",
  CONTRACTUEL: "Contractuel",
};

export const INDEXATION_CATEGORIES = [
  "TO_PREPARE",
  "PENDING",
  "AWAITING_INSEE",
  "BLOCKED",
  "VALIDATED_UNNOTIFIED",
  "INTEGRITY",
  "CHECK_ERROR",
] as const;
export type IndexationCategory = (typeof INDEXATION_CATEGORIES)[number];

export const INDEXATION_CATEGORY_LABELS: Record<IndexationCategory, string> = {
  TO_PREPARE: "À préparer",
  PENDING: "En attente de validation",
  AWAITING_INSEE: "En attente parution INSEE",
  BLOCKED: "Bloquées",
  VALIDATED_UNNOTIFIED: "Validées non notifiées",
  INTEGRITY: "Anomalies de cohérence",
  CHECK_ERROR: "Erreurs du dernier contrôle",
};

/** Paramètre d'URL `?filtre=` ↔ catégorie (lien depuis le digest). */
export const INDEXATION_CATEGORY_SLUGS: Record<IndexationCategory, string> = {
  TO_PREPARE: "a-preparer",
  PENDING: "en-attente",
  AWAITING_INSEE: "attente-insee",
  BLOCKED: "bloquees",
  VALIDATED_UNNOTIFIED: "non-notifiees",
  INTEGRITY: "anomalies",
  CHECK_ERROR: "erreurs-controle",
};

export function categoryFromSlug(slug: string | null | undefined): IndexationCategory | null {
  if (!slug) return null;
  const found = (Object.entries(INDEXATION_CATEGORY_SLUGS) as Array<[IndexationCategory, string]>).find(([, s]) => s === slug);
  return found?.[0] ?? null;
}

export type CalendarEventStatus = "PENDING" | "INDEX_KNOWN" | "INDEX_EXPECTED" | "NO_CHANGE" | "BLOCKED";

export const CALENDAR_STATUS_LABELS: Record<CalendarEventStatus, string> = {
  PENDING: "En attente de validation",
  INDEX_KNOWN: "Indice connu",
  INDEX_EXPECTED: "Indice attendu",
  NO_CHANGE: "Aucune variation",
  BLOCKED: "Bloquée",
};
