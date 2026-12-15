import { revalidateTag } from "next/cache";

/** Étiquette de cache des indicateurs d'une société (tableau de bord, rapports). */
export function societyAnalyticsTag(societyId: string): string {
  return `society-${societyId}-analytics`;
}

/**
 * Rend immédiatement périmés les indicateurs mis en cache d'une société
 * (`getAnalyticsData`, `getConsolidatedAnalyticsData`) : à appeler après toute
 * écriture qui change un chiffre du tableau de bord (facture, paiement,
 * rapprochement, bail, lot). Sans cet appel, le tableau de bord gardait jusqu'à
 * cinq minutes des impayés déjà réglés (15/12/2026).
 */
export function revalidateSocietyAnalytics(societyId: string | null | undefined): void {
  if (!societyId) return;
  try {
    revalidateTag(societyAnalyticsTag(societyId), { expire: 0 });
  } catch {
    // Hors contexte de requête Next (tâche planifiée, test) : le cache expire seul (5 min).
  }
}
