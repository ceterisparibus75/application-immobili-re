// Calcul du loyer applicable à une période de facturation.
//
// Implémentation unique partagée par la génération manuelle / en masse
// (src/actions/invoice-generation.ts), l'aperçu (src/actions/invoice-shared.ts)
// et le cron des brouillons (src/app/api/cron/generate-drafts/route.ts).
//
// Principe : le loyer d'une période est déterminé par la DATE de la période,
// jamais par l'état courant du bail. `lease.currentRentHT` est mis à jour dès
// la validation d'une révision ou la saisie d'un avenant de loyer, y compris
// quand ceux-ci prennent effet plus tard (ex. effet 01/01 validé en
// décembre) : il ne doit donc être utilisé que pour les périodes postérieures
// au dernier changement de loyer (`rentHistory`).
//
// Dates : comparaisons en jours calendaires Europe/Paris (M3, src/lib/paris-date.ts).

import { prisma } from "@/lib/prisma";
import { formatDateFr, parisDaysBetween, toParisDay } from "@/lib/paris-date";

export type RentStepLike = { startDate: Date; endDate: Date | null; rentHT: number };

export type ValidatedRevisionLike = {
  effectiveDate: Date;
  previousRentHT: number;
  newRentHT: number;
  /** Origine du changement de loyer : révision (défaut) ou avenant. */
  source?: "REVISION" | "AVENANT";
};

/**
 * Avenant au bail modifiant le loyer (A14, 17/12/2026). `createLeaseAmendment`
 * reporte le nouveau loyer sur `Lease.currentRentHT` dès la saisie, même si
 * l'avenant prend effet plus tard : comme pour une révision validée, le loyer
 * d'une période se déduit donc de l'historique (`rentHistory`).
 */
export type RentAmendmentLike = {
  effectiveDate: Date;
  previousRentHT: number | null;
  newRentHT: number | null;
};

/** Sélection Prisma des avenants de loyer : `amendments: rentAmendmentsSelect`. */
export const rentAmendmentsSelect = {
  where: { newRentHT: { not: null }, previousRentHT: { not: null } },
  orderBy: { effectiveDate: "asc" as const },
  select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
};

/**
 * Historique complet des changements de loyer d'un bail : révisions validées
 * et avenants de loyer, triés par date d'effet. Seul point de fusion, utilisé
 * par la facturation (`computeProratedPeriodRent`, prorata en cours de
 * période) et le loyer en vigueur hors facturation.
 */
export function rentHistory(
  revisions: ValidatedRevisionLike[] | null | undefined,
  amendments: RentAmendmentLike[] | null | undefined
): ValidatedRevisionLike[] {
  const changes: ValidatedRevisionLike[] = [...(revisions ?? [])];
  for (const amendment of amendments ?? []) {
    if (amendment.previousRentHT == null || amendment.newRentHT == null) continue;
    if (amendment.previousRentHT === amendment.newRentHT) continue;
    changes.push({
      effectiveDate: amendment.effectiveDate,
      previousRentHT: amendment.previousRentHT,
      newRentHT: amendment.newRentHT,
      source: "AVENANT",
    });
  }
  return changes.sort((a, b) => new Date(a.effectiveDate).getTime() - new Date(b.effectiveDate).getTime());
}

export type RevisionProrataLine = {
  label: string;
  quantity: number;
  unitPrice: number;
  vatRate: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

export type RevisionProrataResult = { rentHT: number; lines: RevisionProrataLine[] };

/**
 * Loyer contractuel en vigueur à `date` d'après la chaîne des révisions
 * validées. On part de `currentRentHT` (loyer après la dernière révision) et
 * on remonte la chaîne : chaque révision dont l'effet est postérieur à `date`
 * n'était pas encore applicable, le loyer en vigueur est alors son
 * `previousRentHT`.
 *
 * Seules des révisions VALIDÉES doivent être passées.
 */
export function resolveRentFromRevisions(
  currentRentHT: number,
  revisions: ValidatedRevisionLike[] | null | undefined,
  date: Date
): number {
  if (!revisions || revisions.length === 0) return currentRentHT;
  const sortedDesc = [...revisions].sort(
    (a, b) => new Date(b.effectiveDate).getTime() - new Date(a.effectiveDate).getTime()
  );
  let rent = currentRentHT;
  const day = toParisDay(date).getTime();
  for (const revision of sortedDesc) {
    if (toParisDay(new Date(revision.effectiveDate)).getTime() > day) {
      rent = revision.previousRentHT;
    } else {
      break;
    }
  }
  return rent;
}

/**
 * Calcule le loyer applicable pour une période donnée.
 *
 * Ordre de priorité :
 *  1. franchise (`rentFreeMonths`) → 0
 *  2. paliers datés (`LeaseRentStep`), parcourus par `startDate` décroissante
 *     (et non par `position`, qui n'est qu'un ordre d'affichage)
 *  3. loyer progressif JSON (format actuel `[{ months, rentHT }]`, ou ancien
 *     format `{ steps: [{ fromMonth, rentHT }] }`)
 *  4. loyer issu de la chaîne des révisions validées à `referenceDate`
 *     (`currentRentHT` si aucune révision n'est postérieure à la période)
 *
 * `referenceDate` doit être le début de la période facturée. Une révision
 * qui prend effet APRÈS le début de la période n'est pas appliquée ici : la
 * ventilation avant / après révision est faite par `computeRevisionProrata`.
 */
export function computeRentForPeriod(
  startDate: Date,
  currentRentHT: number,
  progressiveRent: unknown,
  rentFreeMonths: number,
  rentSteps?: RentStepLike[] | null,
  entryDate?: Date | null,
  referenceDate: Date = new Date(),
  validatedRevisions?: ValidatedRevisionLike[] | null
): number {
  // Utiliser entryDate (prise en jouissance) si disponible, sinon startDate (signature)
  const effectiveStart = entryDate ?? startDate;
  const start = toParisDay(new Date(effectiveStart));
  start.setDate(1);
  const now = toParisDay(new Date(referenceDate));
  now.setDate(1);
  const monthsSinceStart =
    (now.getFullYear() - start.getFullYear()) * 12 +
    (now.getMonth() - start.getMonth());

  if (monthsSinceStart < Math.floor(rentFreeMonths)) return 0;

  if (rentSteps && rentSteps.length > 0) {
    const byStartDesc = [...rentSteps].sort(
      (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
    );
    for (const step of byStartDesc) {
      const stepStart = toParisDay(new Date(step.startDate));
      const stepEnd = step.endDate ? toParisDay(new Date(step.endDate)) : null;
      if (now >= stepStart && (!stepEnd || now <= stepEnd)) {
        return step.rentHT;
      }
    }
  }

  if (Array.isArray(progressiveRent) && progressiveRent.length > 0) {
    // Format validé par src/validations/lease.ts
    const progressive = progressiveRent as Array<{ months: number; rentHT: number }>;
    let cumulative = 0;
    for (const period of progressive) {
      cumulative += period.months;
      if (monthsSinceStart < cumulative) return period.rentHT;
    }
  } else if (
    progressiveRent &&
    typeof progressiveRent === "object" &&
    Array.isArray((progressiveRent as { steps?: unknown }).steps)
  ) {
    // Ancien format (rétrocompatibilité, historiquement lu par le cron)
    const steps = (progressiveRent as { steps: Array<{ fromMonth: number; rentHT: number }> }).steps;
    const sorted = [...steps].sort((a, b) => b.fromMonth - a.fromMonth);
    for (const s of sorted) {
      if (monthsSinceStart >= s.fromMonth) return s.rentHT;
    }
  }

  return resolveRentFromRevisions(currentRentHT, validatedRevisions, new Date(referenceDate));
}

/**
 * Si une révision validée prend effet strictement dans la période
 * (`periodStart < effectiveDate <= periodEnd`), retourne deux lignes
 * proratisées (ancien + nouveau loyer). Fonction pure.
 *
 * `separator` permet de conserver le format de libellé de chaque appelant
 * ("—" pour la génération interactive, "-" pour le cron).
 */
export function computeRevisionProrata(
  revisions: ValidatedRevisionLike[] | null | undefined,
  periodStart: Date,
  periodEnd: Date,
  vatRate: number,
  lotLabel: string,
  periodLabel: string,
  separator: string = "—",
  occupiedRange?: { start: Date; end: Date } | null
): RevisionProrataResult | null {
  if (!revisions || revisions.length === 0) return null;
  // Sous-période réellement occupée (entrée / sortie en cours de période) :
  // les jours avant / après révision sont comptés dans cette plage, rapportés
  // au nombre de jours de la période ENTIÈRE.
  const rangeStart = occupiedRange?.start ?? periodStart;
  const rangeEnd = occupiedRange?.end ?? periodEnd;
  const startDay = toParisDay(rangeStart).getTime();
  const endDay = toParisDay(rangeEnd).getTime();
  const revision = [...revisions]
    .filter((r) => {
      const t = toParisDay(new Date(r.effectiveDate)).getTime();
      return t > startDay && t <= endDay;
    })
    .sort((a, b) => new Date(a.effectiveDate).getTime() - new Date(b.effectiveDate).getTime())[0];

  if (!revision) return null;

  const effectiveDate = new Date(revision.effectiveDate);
  const totalDays = parisDaysBetween(periodStart, periodEnd) + 1;
  const daysBefore = parisDaysBetween(rangeStart, effectiveDate);
  const daysAfter = parisDaysBetween(effectiveDate, rangeEnd) + 1;

  if (daysBefore <= 0 || daysAfter <= 0) return null;

  const byAmendment = revision.source === "AVENANT";
  const oldRentHT = Math.round(revision.previousRentHT * daysBefore / totalDays * 100) / 100;
  const newRentHT = Math.round(revision.newRentHT * daysAfter / totalDays * 100) / 100;
  const oldVAT = Math.round(oldRentHT * vatRate / 100 * 100) / 100;
  const newVAT = Math.round(newRentHT * vatRate / 100 * 100) / 100;
  const effDateStr = formatDateFr(effectiveDate);

  return {
    rentHT: oldRentHT + newRentHT,
    lines: [
      {
        label: `Loyer ${lotLabel} ${separator} ${periodLabel} (avant ${byAmendment ? "avenant" : "révision"}, ${daysBefore}/${totalDays} j.)`,
        quantity: 1, unitPrice: oldRentHT, vatRate,
        totalHT: oldRentHT, totalVAT: oldVAT, totalTTC: oldRentHT + oldVAT,
      },
      {
        label: `Loyer ${lotLabel} ${separator} ${periodLabel} (${byAmendment ? "avenant au" : "révisé au"} ${effDateStr}, ${daysAfter}/${totalDays} j.)`,
        quantity: 1, unitPrice: newRentHT, vatRate,
        totalHT: newRentHT, totalVAT: newVAT, totalTTC: newRentHT + newVAT,
      },
    ],
  };
}

/**
 * Variante qui charge depuis la base la révision validée ou l'avenant de
 * loyer prenant effet dans la période (le plus ancien des deux).
 */
export async function buildRevisionProrataLines(
  leaseId: string,
  periodStart: Date,
  periodEnd: Date,
  vatRate: number,
  lotLabel: string,
  periodLabel: string,
  separator: string = "—"
): Promise<RevisionProrataResult | null> {
  const [revision, amendment] = await Promise.all([
    prisma.rentRevision.findFirst({
      where: {
        leaseId,
        isValidated: true,
        effectiveDate: { gt: periodStart, lte: periodEnd },
      },
      orderBy: { effectiveDate: "asc" },
      select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
    }),
    prisma.leaseAmendment.findFirst({
      where: {
        leaseId,
        ...rentAmendmentsSelect.where,
        effectiveDate: { gt: periodStart, lte: periodEnd },
      },
      orderBy: { effectiveDate: "asc" },
      select: rentAmendmentsSelect.select,
    }),
  ]);

  const changes = rentHistory(revision ? [revision] : [], amendment ? [amendment] : []);
  if (changes.length === 0) return null;
  return computeRevisionProrata(changes, periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator);
}

/** Sélection Prisma des révisions validées nécessaires à computeRentForPeriod. */
export const validatedRevisionsSelect = {
  where: { isValidated: true },
  orderBy: { effectiveDate: "asc" as const },
  select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
};

// ─── Occupation réelle et prorata d'entrée / de sortie ─────────────────────
//
// Les périodes de facturation sont calées sur le calendrier (mois, trimestre
// civil, semestre, année ou cycle annuel ancré). Un bail qui commence ou se
// termine en cours de période ne doit loyer ET provisions que pour les jours
// réellement occupés, quelle que soit la périodicité.

export type LeaseOccupancyLike = {
  startDate: Date;
  entryDate?: Date | null;
  endDate?: Date | null;
  exitDate?: Date | null;
  status?: string | null;
};

/** Premier jour d'occupation : prise en jouissance, à défaut date d'effet du bail. */
export function leaseOccupancyStart(lease: LeaseOccupancyLike): Date {
  return toParisDay(new Date(lease.entryDate ?? lease.startDate));
}

/**
 * Dernier jour d'occupation, ou `null` si le bail court toujours.
 *
 * La date de sortie effective prime. À défaut, la date de fin n'est retenue
 * que si le bail est réellement résilié : un bail arrivé à son terme sans
 * congé se poursuit par tacite reconduction (art. 10 loi n° 89-462,
 * art. L145-9 C. com.) et le lot reste occupé.
 */
export function leaseOccupancyEnd(lease: LeaseOccupancyLike): Date | null {
  if (lease.exitDate) return toParisDay(new Date(lease.exitDate));
  if (lease.status === "RESILIE" && lease.endDate) return toParisDay(new Date(lease.endDate));
  return null;
}

export type PeriodOccupancy = {
  /** Premier jour occupé dans la période (null si aucun). */
  occupiedStart: Date | null;
  /** Dernier jour occupé dans la période (null si aucun). */
  occupiedEnd: Date | null;
  occupiedDays: number;
  totalDays: number;
  /** occupiedDays / totalDays (0 à 1). */
  factor: number;
};

/** Jours réellement occupés d'une période (bornes incluses, jours Europe/Paris). */
export function computePeriodOccupancy(
  periodStart: Date,
  periodEnd: Date,
  occupancyStart: Date,
  occupancyEnd: Date | null
): PeriodOccupancy {
  const pStart = toParisDay(periodStart);
  const pEnd = toParisDay(periodEnd);
  const totalDays = Math.max(0, parisDaysBetween(pStart, pEnd) + 1);
  const oStart = toParisDay(occupancyStart);
  const start = oStart > pStart ? oStart : pStart;
  const oEnd = occupancyEnd ? toParisDay(occupancyEnd) : null;
  const end = oEnd && oEnd < pEnd ? oEnd : pEnd;
  const occupiedDays = end >= start ? parisDaysBetween(start, end) + 1 : 0;
  if (occupiedDays === 0 || totalDays === 0) {
    return { occupiedStart: null, occupiedEnd: null, occupiedDays: 0, totalDays, factor: 0 };
  }
  return { occupiedStart: start, occupiedEnd: end, occupiedDays, totalDays, factor: occupiedDays / totalDays };
}

/**
 * Premier jour payant après la franchise de loyer (`rentFreeMonths`, mois
 * éventuellement décimal) : mois entiers ajoutés à la date d'occupation, puis
 * la fraction convertie en jours du mois suivant.
 */
export function firstPaidDay(occupancyStart: Date, rentFreeMonths: number): Date {
  const start = toParisDay(occupancyStart);
  if (!rentFreeMonths || rentFreeMonths <= 0) return start;
  const whole = Math.floor(rentFreeMonths);
  const frac = rentFreeMonths - whole;
  const afterWhole = new Date(start.getFullYear(), start.getMonth() + whole, start.getDate());
  if (frac <= 0) return afterWhole;
  const daysInMonth = new Date(afterWhole.getFullYear(), afterWhole.getMonth() + 1, 0).getDate();
  return new Date(afterWhole.getFullYear(), afterWhole.getMonth(), afterWhole.getDate() + Math.round(frac * daysInMonth));
}

export type ProratedPeriodRentInput = {
  periodStart: Date;
  periodEnd: Date;
  lease: LeaseOccupancyLike & {
    currentRentHT: number;
    progressiveRent: unknown;
    rentFreeMonths?: number | null;
    rentSteps?: RentStepLike[] | null;
    rentRevisions?: ValidatedRevisionLike[] | null;
    /** Avenants de loyer (`rentAmendmentsSelect`), fusionnés aux révisions. */
    amendments?: RentAmendmentLike[] | null;
  };
  /**
   * Restreint les jours facturés à une sous-période (bornes incluses), p. ex.
   * la part d'un titulaire quand un transfert de bail prend effet en cours de
   * période (`holdersForPeriod`, `lease-state-at.ts`). La franchise reste
   * calculée depuis l'entrée dans les lieux ; le prorata porte sur les jours
   * de la période entière.
   */
  restrictTo?: { start: Date; end: Date } | null;
};

export type ProratedPeriodRent = {
  /** Loyer HT dû pour la période (prorata d'occupation et franchise appliqués). */
  rentHT: number;
  /** Loyer de référence d'une période pleine (avant prorata). */
  fullPeriodRentHT: number;
  occupancy: PeriodOccupancy;
  /** Jours payants (occupés hors franchise). */
  paidDays: number;
  /** Premier jour payant de la période (null si aucun). */
  paidStart: Date | null;
  /** Mentions à ajouter au libellé de la ligne de loyer. */
  prorataLabel: string;
};

/**
 * Loyer d'une période, proratisé aux jours réellement occupés (entrée et
 * sortie en cours de période) et à la franchise, pour toute périodicité.
 *
 * Exemple : bail trimestriel de 3 000 € entré le 15/02/2026, période civile
 * T1 (01/01–31/03 = 90 j.) → 45 j. occupés → 3 000 × 45 / 90 = 1 500 €.
 *
 * Les provisions sur charges suivent `occupancy.factor` (la franchise ne
 * porte que sur le loyer).
 */
export function computeProratedPeriodRent({ periodStart, periodEnd, lease, restrictTo }: ProratedPeriodRentInput): ProratedPeriodRent {
  let occupancyStart = leaseOccupancyStart(lease);
  let occupancyEnd = leaseOccupancyEnd(lease);
  if (restrictTo) {
    const rStart = toParisDay(new Date(restrictTo.start));
    const rEnd = toParisDay(new Date(restrictTo.end));
    if (rStart > occupancyStart) occupancyStart = rStart;
    if (!occupancyEnd || rEnd < occupancyEnd) occupancyEnd = rEnd;
  }
  const occupancy = computePeriodOccupancy(periodStart, periodEnd, occupancyStart, occupancyEnd);
  const rentFreeMonths = lease.rentFreeMonths ?? 0;
  if (occupancy.occupiedDays === 0 || !occupancy.occupiedStart || !occupancy.occupiedEnd) {
    return { rentHT: 0, fullPeriodRentHT: 0, occupancy, paidDays: 0, paidStart: null, prorataLabel: "" };
  }

  const paidFrom = firstPaidDay(leaseOccupancyStart(lease), rentFreeMonths);
  const paidStart = paidFrom > occupancy.occupiedStart ? paidFrom : occupancy.occupiedStart;
  const paidDays = paidStart <= occupancy.occupiedEnd ? parisDaysBetween(paidStart, occupancy.occupiedEnd) + 1 : 0;
  const freeDays = occupancy.occupiedDays - paidDays;

  let label = "";
  if (occupancy.occupiedDays < occupancy.totalDays) {
    label += ` (prorata ${occupancy.occupiedDays}/${occupancy.totalDays} j.)`;
  }
  if (freeDays > 0) {
    label += ` (franchise ${freeDays}/${occupancy.totalDays} j.)`;
  }

  if (paidDays === 0) {
    return { rentHT: 0, fullPeriodRentHT: 0, occupancy, paidDays, paidStart: null, prorataLabel: label };
  }

  // Loyer en vigueur au premier jour payant de la période (paliers, loyer
  // progressif, chaîne des révisions et des avenants de loyer).
  const fullPeriodRentHT = computeRentForPeriod(
    lease.startDate,
    lease.currentRentHT,
    lease.progressiveRent,
    rentFreeMonths,
    lease.rentSteps,
    lease.entryDate,
    paidStart,
    rentHistory(lease.rentRevisions, lease.amendments)
  );
  const rentHT = paidDays === occupancy.totalDays
    ? fullPeriodRentHT
    : Math.round((fullPeriodRentHT * paidDays / occupancy.totalDays) * 100) / 100;

  return { rentHT, fullPeriodRentHT, occupancy, paidDays, paidStart, prorataLabel: label };
}

/** Provision d'une période (mensualité × nombre de mois) au prorata des jours occupés. */
export function proratedProvisionHT(monthlyAmount: number, monthsInPeriod: number, occupancy: PeriodOccupancy): number {
  const full = monthlyAmount * monthsInPeriod;
  if (occupancy.factor >= 1) return full;
  return Math.round(full * occupancy.factor * 100) / 100;
}
