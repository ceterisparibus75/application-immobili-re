// État d'un bail à une date ou sur une période (audit Codex du 17/12/2026, A88 à A93).
//
// Principe : un moteur financier qui calcule une période passée ou future ne
// lit JAMAIS la situation actuelle du bail (`Lease.tenantId`, `LeaseLot`,
// provisions actives) telle quelle. Il reconstitue l'état en vigueur à la date
// de la période à partir des historiques existants :
//   - titulaires : `LeaseTenantHistory` (startDate inclus, endDate exclu : à un
//     transfert, l'ancien titulaire se termine le jour où le nouveau commence) ;
//   - lots : avenants (`LeaseAmendment.otherChanges`), clés `lotsAdded` /
//     `lotsRemoved` écrites par le serveur depuis le 17/12/2026, et clés
//     historiques `lotAdded` / `lotRemoved` écrites par l'écran des lots ;
//   - loyer : `rentHistory` (révisions validées et avenants, `rent-period.ts`) ;
//   - provisions : `ChargeProvision.startDate` / `endDate` (bornes incluses).
//
// Dates : jours calendaires Europe/Paris (`paris-date.ts`).

import { addParisDays, parisDaysBetween, toParisDay } from "@/lib/paris-date";
import {
  computeRentForPeriod,
  rentHistory,
  type RentAmendmentLike,
  type RentStepLike,
  type ValidatedRevisionLike,
} from "@/lib/rent-period";

// ─── Titulaires ──────────────────────────────────────────────────────────────

export type TenantHistoryLike = { tenantId: string; startDate: Date; endDate: Date | null };

/** Sélection Prisma de l'historique des titulaires : `tenantHistories: tenantHistoriesSelect`. */
export const tenantHistoriesSelect = {
  orderBy: { startDate: "asc" as const },
  select: { tenantId: true, startDate: true, endDate: true },
};

export type LeaseHolderSource = {
  /** Titulaire enregistré sur le bail (repli si aucun historique ne couvre la date). */
  tenantId: string;
  tenantHistories?: TenantHistoryLike[] | null;
};

function dayTime(date: Date): number {
  return toParisDay(new Date(date)).getTime();
}

/**
 * Titulaire du bail le jour `date` : ligne d'historique qui couvre ce jour
 * (début inclus, fin exclue), la plus récente si plusieurs se chevauchent ; à
 * défaut d'historique couvrant ce jour, le titulaire enregistré sur le bail.
 */
export function tenantAt(lease: LeaseHolderSource, date: Date): string {
  const day = dayTime(date);
  let best: TenantHistoryLike | null = null;
  for (const row of lease.tenantHistories ?? []) {
    const start = dayTime(row.startDate);
    if (start > day) continue;
    if (row.endDate && dayTime(row.endDate) <= day) continue;
    if (!best || start >= dayTime(best.startDate)) best = row;
  }
  return best?.tenantId ?? lease.tenantId;
}

export type HolderSegment = { tenantId: string; start: Date; end: Date; days: number };

/**
 * Titulaires successifs sur [start, end] (bornes incluses, jours Paris), en
 * segments contigus. Une période sans changement de titulaire renvoie un seul
 * segment couvrant toute la période.
 */
export function holdersForPeriod(lease: LeaseHolderSource, start: Date, end: Date): HolderSegment[] {
  const first = toParisDay(new Date(start));
  const last = toParisDay(new Date(end));
  if (last < first) return [];
  // Jours de bascule possibles : débuts et fins d'historique dans la période.
  const cuts = new Set<number>([first.getTime()]);
  for (const row of lease.tenantHistories ?? []) {
    for (const d of [row.startDate, row.endDate]) {
      if (!d) continue;
      const t = dayTime(d);
      if (t > first.getTime() && t <= last.getTime()) cuts.add(t);
    }
  }
  const starts = [...cuts].sort((a, b) => a - b).map((t) => new Date(t));
  const segments: HolderSegment[] = [];
  starts.forEach((segStart, i) => {
    const segEnd = i + 1 < starts.length ? addParisDays(starts[i + 1]!, -1) : last;
    const tenantId = tenantAt(lease, segStart);
    const prev = segments[segments.length - 1];
    if (prev && prev.tenantId === tenantId) {
      prev.end = segEnd;
      prev.days = parisDaysBetween(prev.start, segEnd) + 1;
    } else {
      segments.push({ tenantId, start: segStart, end: segEnd, days: parisDaysBetween(segStart, segEnd) + 1 });
    }
  });
  return segments;
}

/**
 * Part de chaque titulaire d'une période (prorata des jours de titularité),
 * pour attribuer un solde (régularisation de charges) aux titulaires de la
 * période régularisée et non au titulaire actuel. Montants arrondis au
 * centime ; le dernier segment absorbe l'écart d'arrondi.
 */
export function splitAmountByHolders(
  amount: number,
  segments: HolderSegment[],
): Array<HolderSegment & { amount: number; ratio: number }> {
  // Un même titulaire peut revenir (A → B → A) : ses jours sont cumulés.
  const byTenant = new Map<string, HolderSegment>();
  for (const s of segments) {
    const prev = byTenant.get(s.tenantId);
    if (prev) {
      byTenant.set(s.tenantId, { ...prev, end: s.end, days: prev.days + s.days });
    } else {
      byTenant.set(s.tenantId, { ...s });
    }
  }
  const merged = [...byTenant.values()];
  const totalDays = merged.reduce((s, m) => s + m.days, 0);
  if (totalDays === 0) return [];
  let allocated = 0;
  return merged.map((m, i) => {
    const ratio = m.days / totalDays;
    const value = i === merged.length - 1
      ? Math.round((amount - allocated) * 100) / 100
      : Math.round(amount * ratio * 100) / 100;
    allocated += value;
    return { ...m, amount: value, ratio };
  });
}

// ─── Lots ────────────────────────────────────────────────────────────────────

export type LotAmendmentLike = { effectiveDate: Date; otherChanges?: unknown };

/** Sélection Prisma des avenants portant sur les lots : `amendments: lotAmendmentsSelect`. */
export const lotAmendmentsSelect = {
  where: { amendmentType: "AVENANT_LOT" as const },
  orderBy: { effectiveDate: "asc" as const },
  select: { effectiveDate: true, otherChanges: true },
};

export type LotChanges = { added: string[]; removed: string[] };

function stringList(value: unknown): string[] {
  if (typeof value === "string" && value.length > 0) return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.length > 0);
  return [];
}

/** Lots ajoutés / retirés par un avenant (clés serveur et clés historiques de l'écran). */
export function lotChangesOf(otherChanges: unknown): LotChanges {
  if (!otherChanges || typeof otherChanges !== "object") return { added: [], removed: [] };
  const o = otherChanges as Record<string, unknown>;
  return {
    added: [...new Set([...stringList(o.lotsAdded), ...stringList(o.lotAdded)])],
    removed: [...new Set([...stringList(o.lotsRemoved), ...stringList(o.lotRemoved)])],
  };
}

/** Trace écrite par `createLeaseAmendment` dans `otherChanges` (historique des lots). */
export function lotChangesRecord(added: readonly string[] | undefined, removed: readonly string[] | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (added && added.length > 0) out.lotsAdded = [...new Set(added)];
  if (removed && removed.length > 0) out.lotsRemoved = [...new Set(removed)];
  return out;
}

export type LeaseLotsSource = {
  /** Lot principal actuel. */
  lotId: string;
  /** Lots actuellement rattachés (`LeaseLot`). */
  leaseLots?: Array<{ lotId: string }> | null;
  /** Avenants de lot (`lotAmendmentsSelect`). */
  lotAmendments?: LotAmendmentLike[] | null;
};

/**
 * Lots du bail en vigueur le jour `date`. On part de la composition actuelle
 * et on défait, du plus récent au plus ancien, chaque avenant dont l'effet est
 * postérieur à `date` : un lot ajouté plus tard n'était pas encore loué, un
 * lot retiré plus tard l'était encore. Un lot ajouté prend effet à sa date
 * d'effet (incluse) ; un lot retiré cesse d'être loué à sa date d'effet.
 */
export function lotIdsAt(lease: LeaseLotsSource, date: Date): string[] {
  const lots = new Set<string>([lease.lotId, ...(lease.leaseLots ?? []).map((l) => l.lotId)].filter(Boolean));
  const day = dayTime(date);
  const desc = [...(lease.lotAmendments ?? [])].sort(
    (a, b) => new Date(b.effectiveDate).getTime() - new Date(a.effectiveDate).getTime(),
  );
  for (const amendment of desc) {
    if (dayTime(amendment.effectiveDate) <= day) break;
    const { added, removed } = lotChangesOf(amendment.otherChanges);
    for (const id of added) lots.delete(id);
    for (const id of removed) lots.add(id);
  }
  // Le lot principal actuel reste loué (il ne peut pas être retiré).
  lots.add(lease.lotId);
  return [...lots];
}

export type LotSegment = { start: Date; end: Date; days: number; lotIds: string[] };

/** Composition du bail par sous-période de [start, end] (bornes incluses). */
export function lotSegmentsForPeriod(lease: LeaseLotsSource, start: Date, end: Date): LotSegment[] {
  const first = toParisDay(new Date(start));
  const last = toParisDay(new Date(end));
  if (last < first) return [];
  const cuts = new Set<number>([first.getTime()]);
  for (const a of lease.lotAmendments ?? []) {
    const t = dayTime(a.effectiveDate);
    if (t > first.getTime() && t <= last.getTime()) cuts.add(t);
  }
  const starts = [...cuts].sort((a, b) => a - b).map((t) => new Date(t));
  const segments: LotSegment[] = [];
  starts.forEach((segStart, i) => {
    const segEnd = i + 1 < starts.length ? addParisDays(starts[i + 1]!, -1) : last;
    const lotIds = lotIdsAt(lease, segStart);
    const prev = segments[segments.length - 1];
    const key = (ids: string[]) => [...ids].sort().join("|");
    if (prev && key(prev.lotIds) === key(lotIds)) {
      prev.end = segEnd;
      prev.days = parisDaysBetween(prev.start, segEnd) + 1;
    } else {
      segments.push({ start: segStart, end: segEnd, days: parisDaysBetween(segStart, segEnd) + 1, lotIds });
    }
  });
  return segments;
}

// ─── Provisions ──────────────────────────────────────────────────────────────

export type ChargeProvisionInForceLike = {
  monthlyAmount: number;
  vatRate: number;
  label: string;
  /** Date d'effet ; absente ou illisible = pas de borne (données anciennes). */
  startDate?: Date | null;
  endDate?: Date | null;
};

/**
 * Sélection Prisma des provisions pour la facturation :
 * `chargeProvisions: chargeProvisionsBillingSelect`. Le filtre temporel est
 * appliqué par `provisionsForRange` (même règle pour tous les chemins).
 */
export const chargeProvisionsBillingSelect = {
  where: { isActive: true },
  select: { monthlyAmount: true, vatRate: true, label: true, startDate: true, endDate: true },
};

/** Date valide, ou null (borne absente ou illisible = pas de borne). */
function validDay(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : toParisDay(date);
}

/** La provision est-elle en vigueur le jour `date` (bornes incluses) ? */
export function provisionInForceOn(provision: Pick<ChargeProvisionInForceLike, "startDate" | "endDate">, date: Date): boolean {
  const day = dayTime(date);
  const start = validDay(provision.startDate);
  const end = validDay(provision.endDate);
  if (start && start.getTime() > day) return false;
  if (end && end.getTime() < day) return false;
  return true;
}

export type ProvisionInRange<P> = { provision: P; start: Date; end: Date; days: number };

/**
 * Provisions en vigueur sur [rangeStart, rangeEnd] (jours occupés de la
 * période), avec les jours de vigueur dans cette plage. Une provision dont
 * l'effet tombe en cours de période n'est due qu'à compter de sa date d'effet.
 */
export function provisionsForRange<P extends Pick<ChargeProvisionInForceLike, "startDate" | "endDate">>(
  provisions: readonly P[] | null | undefined,
  rangeStart: Date,
  rangeEnd: Date,
): Array<ProvisionInRange<P>> {
  const from = toParisDay(new Date(rangeStart));
  const to = toParisDay(new Date(rangeEnd));
  const out: Array<ProvisionInRange<P>> = [];
  for (const provision of provisions ?? []) {
    const pStart = validDay(provision.startDate);
    const pEnd = validDay(provision.endDate);
    const start = pStart && pStart > from ? pStart : from;
    const end = pEnd && pEnd < to ? pEnd : to;
    if (end < start) continue;
    out.push({ provision, start, end, days: parisDaysBetween(start, end) + 1 });
  }
  return out;
}

/**
 * Montant HT d'une provision pour une période : mensualité × mois de la
 * période, au prorata des jours de vigueur (dans les jours occupés) sur le
 * nombre de jours de la période entière.
 */
export function provisionAmountForDays(monthlyAmount: number, monthsInPeriod: number, days: number, totalDays: number): number {
  const full = monthlyAmount * monthsInPeriod;
  if (totalDays <= 0 || days >= totalDays) return full;
  return Math.round(full * days / totalDays * 100) / 100;
}

// ─── État complet à une date ─────────────────────────────────────────────────

export type LeaseStateSource = LeaseHolderSource & LeaseLotsSource & {
  startDate: Date;
  entryDate?: Date | null;
  currentRentHT: number;
  progressiveRent?: unknown;
  rentFreeMonths?: number | null;
  rentSteps?: RentStepLike[] | null;
  rentRevisions?: ValidatedRevisionLike[] | null;
  amendments?: RentAmendmentLike[] | null;
  chargeProvisions?: ChargeProvisionInForceLike[] | null;
};

export type LeaseStateAt = {
  tenantId: string;
  lotIds: string[];
  /** Loyer HT d'une période pleine en vigueur ce jour (paliers, franchise, révisions, avenants). */
  rentHT: number;
  provisions: ChargeProvisionInForceLike[];
};

/** Titulaire, lots, loyer et provisions en vigueur le jour `date`. */
export function leaseStateAt(lease: LeaseStateSource, date: Date): LeaseStateAt {
  return {
    tenantId: tenantAt(lease, date),
    lotIds: lotIdsAt(lease, date),
    rentHT: computeRentForPeriod(
      lease.startDate,
      lease.currentRentHT,
      lease.progressiveRent ?? null,
      lease.rentFreeMonths ?? 0,
      lease.rentSteps,
      lease.entryDate,
      date,
      rentHistory(lease.rentRevisions, lease.amendments),
    ),
    provisions: (lease.chargeProvisions ?? []).filter((p) => provisionInForceOn(p, date)),
  };
}

// ─── Lecture pour les états des lieux (A125, fusion du 16/12/2026) ───────────
//
// Titulaire et lot principal d'un bail à la date d'un état des lieux, repris
// de `inspection-lease-state.ts` (chantier travaux-edl), qui réexporte
// désormais ces fonctions. Lot principal : avenants `AVENANT_LOT` dont
// `otherChanges` porte `newPrimaryLot` / `previousPrimaryLot` (écran des lots,
// et serveur depuis la fusion), défaits du plus récent au plus ancien.
// Particularité de l'état des lieux : un état des lieux d'entrée antérieur à
// la prise d'effet retient le premier titulaire.

export type HolderPeriod<T> = { startDate: Date; endDate: Date | null; tenant: T };

/** Titulaire du bail à la date `at` (repli : titulaire actuel ; avant le premier titulaire : celui-ci). */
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
