// Lots secondaires du bail complet et changement d'immeuble (audit Codex A213).
//
// Les lots secondaires proposés sont ceux de l'immeuble du lot principal. Au
// changement d'immeuble, ceux de l'ancien immeuble ne sont plus visibles : ils
// sont retirés de la sélection (et l'écran le signale), sauf si l'utilisateur
// a coché « Associer des lots de plusieurs immeubles ». Le serveur applique la
// même règle (`src/lib/lease-creation.ts`).

export type SecondaryLotCandidate = { id: string; number: string; building: { id: string } };

/**
 * Sélection conservée et lots retirés quand l'immeuble du lot principal devient
 * `buildingId` (null : nouvel immeuble, qui n'a encore aucun lot).
 */
export function pruneSecondaryLots(
  selectedIds: string[],
  lots: SecondaryLotCandidate[],
  buildingId: string | null,
  allowMultiBuilding: boolean,
): { kept: string[]; removed: SecondaryLotCandidate[] } {
  if (allowMultiBuilding) return { kept: selectedIds, removed: [] };
  const kept: string[] = [];
  const removed: SecondaryLotCandidate[] = [];
  for (const id of selectedIds) {
    const lot = lots.find((l) => l.id === id);
    if (lot && buildingId && lot.building.id === buildingId) kept.push(id);
    else if (lot) removed.push(lot);
  }
  return { kept, removed };
}

/** Message affiché quand des lots secondaires ont été retirés. */
export function prunedSecondaryLotsMessage(removed: SecondaryLotCandidate[]): string | null {
  if (removed.length === 0) return null;
  const numbers = removed.map((l) => l.number).join(", ");
  return removed.length === 1
    ? `Lot secondaire ${numbers} retiré : il n'appartient pas à l'immeuble choisi.`
    : `Lots secondaires ${numbers} retirés : ils n'appartiennent pas à l'immeuble choisi.`;
}

/** Lots proposés en lots secondaires (vacants, hors lot principal). */
export function secondaryLotChoices<T extends SecondaryLotCandidate & { status: string }>(
  lots: T[],
  primaryLotId: string,
  buildingId: string | null,
  allowMultiBuilding: boolean,
): T[] {
  return lots.filter(
    (l) => l.status === "VACANT" && l.id !== primaryLotId && (allowMultiBuilding || (buildingId !== null && l.building.id === buildingId)),
  );
}
