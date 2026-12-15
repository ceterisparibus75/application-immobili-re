/**
 * Allocation des charges au niveau immeuble vers ses lots.
 *
 * Une `Charge` est saisie au niveau `Building`. Pour la synthèse fiscale et
 * la ventilation entre bénéficiaires en cas de démembrement, on a besoin de
 * connaître la part allouable à chaque lot.
 *
 * La règle d'allocation dépend du `ChargeCategory.allocationMethod` :
 *  - TANTIEME      : au prorata de `Lot.commonShares` (tantièmes)
 *  - SURFACE       : au prorata de `Lot.area`
 *  - NB_LOTS       : division égale (1/N par lot du building)
 *  - PERSONNALISE  : depuis `AllocationKeyEntry { lotId, percentage }`
 *  - COMPTEUR      : non implémenté (nécessite `MeterReading`), fallback NB_LOTS
 *
 * La nature de la charge module ce qui est "à la charge du propriétaire" :
 *  - PROPRIETAIRE      : 100 %
 *  - RECUPERABLE       :   0 %  (récupéré sur le locataire)
 *  - MIXTE             : 100 - recoverableRate %
 *
 * Toutes les fonctions ici sont pures (entrées = données structurées,
 * sorties = nombres). Les requêtes BDD sont faites par les helpers de
 * niveau supérieur (cf. lot-fiscal-summary).
 */

export type AllocationMethod = "TANTIEME" | "SURFACE" | "NB_LOTS" | "COMPTEUR" | "PERSONNALISE";
export type ChargeNature = "PROPRIETAIRE" | "RECUPERABLE" | "MIXTE";

export interface LotForAllocation {
  id: string;
  area: number;
  commonShares: number | null;
}

/**
 * Tolérance (en points de pourcentage) acceptée sur la somme d'une clé
 * personnalisée à l'enregistrement (A95, 17/12/2026). Au-delà, la clé est
 * refusée ; le formulaire propose « Normaliser ».
 */
export const ALLOCATION_KEY_TOLERANCE = 0.01;

/** Somme des pourcentages d'une clé (parts négatives ignorées). */
export function allocationKeyTotal(entries: Array<{ percentage: number }>): number {
  return entries.reduce((s, e) => s + Math.max(0, e.percentage), 0);
}

/**
 * Quote-part (0..1) d'un lot dans une clé personnalisée, NORMALISÉE pour que
 * la somme des parts fasse exactement 100 % (A95) : une clé historique à
 * 50,2 % + 50,2 % répartissait 100,4 % de la charge. Lot absent : 0.
 */
export function normalizedKeyShare(entries: Array<{ lotId: string; percentage: number }>, lotId: string): number {
  const total = allocationKeyTotal(entries);
  if (total <= 0) return 0;
  const entry = entries.find((e) => e.lotId === lotId);
  return entry ? Math.max(0, entry.percentage) / total : 0;
}

/**
 * Ramène des pourcentages à une somme d'exactement 100,00 (2 décimales), en
 * attribuant l'écart d'arrondi aux plus grands restes. Bouton « Normaliser ».
 */
export function normalizePercentages(values: number[]): number[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => 0);
  const shares = distributeCents(100, values.map((v) => Math.max(0, v) / total));
  return shares;
}

/**
 * Répartit `amount` (en euros) selon des quotes-parts (0..1) au centime près
 * (méthode des plus grands restes) : la somme des montants égale exactement
 * `amount × Σ quotes-parts`, arrondi au centime — donc la charge entière quand
 * les quotes-parts couvrent 100 % (A95). Montants négatifs (avoirs) gérés.
 */
export function distributeCents(amount: number, weights: number[]): number[] {
  const sign = amount < 0 ? -1 : 1;
  const totalWeight = weights.reduce((s, w) => s + Math.max(0, w), 0);
  const targetCents = Math.round(Math.abs(amount) * 100 * Math.min(1, totalWeight) + 1e-6);
  if (targetCents === 0 || totalWeight <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (Math.abs(amount) * 100 * Math.max(0, w)) / Math.max(1, totalWeight));
  const floors = raw.map((r) => Math.floor(r + 1e-9));
  let remaining = targetCents - floors.reduce((s, f) => s + f, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r + 1e-9) }))
    .filter(({ i }) => (weights[i] ?? 0) > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remaining > 0 && order.length > 0; k = (k + 1) % order.length) {
    const idx = order[k]!.i;
    floors[idx] = (floors[idx] ?? 0) + 1;
    remaining -= 1;
  }
  for (let k = order.length - 1; remaining < 0 && k >= 0; k -= 1) {
    const idx = order[k]!.i;
    if ((floors[idx] ?? 0) > 0) {
      floors[idx] = (floors[idx] ?? 0) - 1;
      remaining += 1;
    }
  }
  return floors.map((c) => (sign * c) / 100);
}

/** Lots de l'immeuble absents d'une clé personnalisée (A96). */
export function lotsMissingFromKey(entries: Array<{ lotId: string }>, lotIds: string[]): string[] {
  const inKey = new Set(entries.map((e) => e.lotId));
  return lotIds.filter((id) => !inKey.has(id));
}

export interface AllocationKeyForCategory {
  entries: Array<{ lotId: string; percentage: number }>;
}

export interface ChargeCategoryForAllocation {
  id: string;
  nature: ChargeNature;
  recoverableRate: number | null;
  allocationMethod: AllocationMethod;
  allocationKeys: AllocationKeyForCategory[];
}

/**
 * Calcule la part du montant supportée par le propriétaire (par opposition
 * à ce qui est récupéré sur le locataire).
 */
export function ownerBornAmount(amount: number, category: Pick<ChargeCategoryForAllocation, "nature" | "recoverableRate">): number {
  switch (category.nature) {
    case "PROPRIETAIRE":
      return amount;
    case "RECUPERABLE":
      return 0;
    case "MIXTE": {
      const rate = category.recoverableRate ?? 100;
      const ownerShare = Math.max(0, Math.min(100, 100 - rate));
      return round2(amount * (ownerShare / 100));
    }
  }
}

/**
 * Retourne la quote-part (0..1) attribuée à un lot donné selon la méthode
 * d'allocation de la catégorie. Retourne 0 si le lot n'est pas concerné.
 */
export function lotShareForChargeCategory(
  lotId: string,
  category: ChargeCategoryForAllocation,
  buildingLots: LotForAllocation[],
): number {
  if (buildingLots.length === 0) return 0;
  const lot = buildingLots.find((l) => l.id === lotId);
  if (!lot) return 0;

  switch (category.allocationMethod) {
    case "PERSONNALISE": {
      // On retient la première clé personnalisée si présente
      const key = category.allocationKeys[0];
      if (!key) return 0;
      // Parts normalisées à 100 % (A95).
      return Math.max(0, Math.min(1, normalizedKeyShare(key.entries, lotId)));
    }

    case "TANTIEME": {
      const totalShares = buildingLots.reduce((s, l) => s + (l.commonShares ?? 0), 0);
      if (totalShares === 0) {
        // Aucun tantième renseigné — fallback NB_LOTS pour ne pas perdre la charge
        return 1 / buildingLots.length;
      }
      return (lot.commonShares ?? 0) / totalShares;
    }

    case "SURFACE": {
      const totalArea = buildingLots.reduce((s, l) => s + (l.area ?? 0), 0);
      if (totalArea === 0) return 1 / buildingLots.length;
      return (lot.area ?? 0) / totalArea;
    }

    case "NB_LOTS":
    case "COMPTEUR": // fallback en l'absence de relevés
      return 1 / buildingLots.length;
  }
}

/**
 * Combine `ownerBornAmount` et `lotShareForChargeCategory` pour retourner
 * la part d'une charge effectivement à reporter sur un lot pour la fiscalité.
 */
export function allocateChargeToLot(
  charge: { amount: number },
  category: ChargeCategoryForAllocation,
  lotId: string,
  buildingLots: LotForAllocation[],
): number {
  const ownerAmount = ownerBornAmount(charge.amount, category);
  if (ownerAmount === 0) return 0;
  // Répartition au centime sur tous les lots de l'immeuble (A95) : la somme
  // des parts des lots égale la charge, sans centime perdu ou créé.
  const index = buildingLots.findIndex((l) => l.id === lotId);
  if (index < 0) return 0;
  const amounts = distributeCents(
    ownerAmount,
    buildingLots.map((l) => lotShareForChargeCategory(l.id, category, buildingLots)),
  );
  return amounts[index] ?? 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
