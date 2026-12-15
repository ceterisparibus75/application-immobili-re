/**
 * Titulaire et lot d'un bail à la date d'un état des lieux (audit A125).
 *
 * Un état des lieux affichait le locataire et le lot ACTUELS du bail : après
 * une cession ou un changement de lot principal, un état des lieux ancien
 * changeait de locataire et de lot. Lecture minimale locale, à unifier avec
 * `src/lib/lease-state-at.ts` (autre chantier) à la fusion :
 * - titulaire : historique `LeaseTenantHistory` (début inclus, fin exclue) ;
 * - lot principal : avenants `AVENANT_LOT` dont `otherChanges` porte
 *   `newPrimaryLot` / `previousPrimaryLot`, défaits du plus récent au plus
 *   ancien tant que leur date d'effet est postérieure à l'état des lieux.
 * Sans historique exploitable, le titulaire et le lot actuels sont repris.
 */

export type HolderPeriod<T> = { startDate: Date; endDate: Date | null; tenant: T };

/** Titulaire du bail à la date `at` (repli : titulaire actuel). */
export function holderAt<T>(periods: readonly HolderPeriod<T>[], at: Date, current: T): T {
  const time = at.getTime();
  const match = periods.find(
    (p) => p.startDate.getTime() <= time && (p.endDate === null || time < p.endDate.getTime())
  );
  if (match) return match.tenant;
  const sorted = [...periods].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  // État des lieux d'entrée réalisé avant la prise d'effet : premier titulaire.
  if (sorted[0] && time < sorted[0].startDate.getTime()) return sorted[0].tenant;
  return current;
}

export type LotAmendment = { effectiveDate: Date; createdAt?: Date | null; otherChanges: unknown };

function lotChange(otherChanges: unknown): { next?: string; previous?: string } {
  if (!otherChanges || typeof otherChanges !== "object") return {};
  const o = otherChanges as Record<string, unknown>;
  return {
    next: typeof o.newPrimaryLot === "string" ? o.newPrimaryLot : undefined,
    previous: typeof o.previousPrimaryLot === "string" ? o.previousPrimaryLot : undefined,
  };
}

/** Lot principal du bail à la date `at`, à partir du lot actuel et des avenants de lot. */
export function primaryLotIdAt(currentLotId: string, amendments: readonly LotAmendment[], at: Date): string {
  const time = at.getTime();
  const changes = amendments
    .filter((a) => lotChange(a.otherChanges).next)
    .sort(
      (a, b) =>
        b.effectiveDate.getTime() - a.effectiveDate.getTime() ||
        (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)
    );
  let lotId = currentLotId;
  for (const a of changes) {
    if (a.effectiveDate.getTime() <= time) break;
    const { previous } = lotChange(a.otherChanges);
    if (previous) lotId = previous;
  }
  return lotId;
}
