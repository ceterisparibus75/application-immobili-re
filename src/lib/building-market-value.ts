/**
 * Valeur vénale retenue pour un immeuble (A84, audit du 17/12/2026).
 *
 * Règle unique du tableau de bord (`analytics.ts`, rendement brut) et de la
 * consolidation propriétaire (`owner.ts`, tableau des immeubles) :
 * 1. dernière évaluation IA terminée (`PropertyValuation.estimatedValueMid`) ;
 * 2. à défaut, valeur de marché saisie sur la fiche (`Building.marketValue`) ;
 * 3. à défaut, prix d'acquisition (`Building.acquisitionPrice`).
 *
 * Retourne null si aucune des trois n'est renseignée.
 */
export function buildingMarketValue(input: {
  aiValue?: number | null;
  marketValue?: number | null;
  acquisitionPrice?: number | null;
}): number | null {
  return input.aiValue ?? input.marketValue ?? input.acquisitionPrice ?? null;
}
