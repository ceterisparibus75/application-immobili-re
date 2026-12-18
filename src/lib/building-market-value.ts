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

/**
 * Périmètre de la valorisation (A348, audit du 15/12/2026) : nombre d'immeubles
 * dont la valeur est connue (`buildingMarketValue` > 0) sur le total.
 *
 * Le rendement brut ne divise jamais les revenus de N immeubles par la valeur
 * de M < N immeubles : lorsque la valorisation est incomplète, revenus ET
 * valeurs sont limités aux mêmes immeubles (ceux qui ont une valeur), et le
 * périmètre est affiché (« sur 1 immeuble sur 2 »). Aucun immeuble valorisé :
 * pas de rendement.
 */
export type ValuationCoverage = { valuedBuildings: number; totalBuildings: number };

/** Libellé du périmètre couvert, ou null si tous les immeubles ont une valeur. */
export function valuationScopeLabel(coverage: ValuationCoverage | null | undefined): string | null {
  if (!coverage || coverage.totalBuildings <= 0) return null;
  const { valuedBuildings: v, totalBuildings: t } = coverage;
  if (v >= t) return null;
  return `sur ${v} immeuble${v > 1 ? "s" : ""} sur ${t}`;
}
