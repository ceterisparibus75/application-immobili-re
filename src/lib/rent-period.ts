// Calcul du loyer applicable à une période de facturation.
//
// Implémentation unique partagée par la génération manuelle / en masse
// (src/actions/invoice-generation.ts), l'aperçu (src/actions/invoice-shared.ts)
// et le cron des brouillons (src/app/api/cron/generate-drafts/route.ts).
//
// Principe : le loyer d'une période est déterminé par la DATE de la période,
// jamais par l'état courant du bail. `lease.currentRentHT` est mis à jour dès
// la validation d'une révision, y compris quand celle-ci prend effet plus tard
// (ex. effet 01/01 validée en décembre) : il ne doit donc être utilisé que
// pour les périodes postérieures à la dernière révision validée.
//
// Dates : comparaisons en jours calendaires Europe/Paris (M3, src/lib/paris-date.ts).

import { prisma } from "@/lib/prisma";
import { formatDateFr, parisDaysBetween, toParisDay } from "@/lib/paris-date";

export type RentStepLike = { startDate: Date; endDate: Date | null; rentHT: number };

export type ValidatedRevisionLike = {
  effectiveDate: Date;
  previousRentHT: number;
  newRentHT: number;
};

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
  separator: string = "—"
): RevisionProrataResult | null {
  if (!revisions || revisions.length === 0) return null;
  const startDay = toParisDay(periodStart).getTime();
  const endDay = toParisDay(periodEnd).getTime();
  const revision = [...revisions]
    .filter((r) => {
      const t = toParisDay(new Date(r.effectiveDate)).getTime();
      return t > startDay && t <= endDay;
    })
    .sort((a, b) => new Date(a.effectiveDate).getTime() - new Date(b.effectiveDate).getTime())[0];

  if (!revision) return null;

  const effectiveDate = new Date(revision.effectiveDate);
  const totalDays = parisDaysBetween(periodStart, periodEnd) + 1;
  const daysBefore = parisDaysBetween(periodStart, effectiveDate);
  const daysAfter = totalDays - daysBefore;

  if (daysBefore <= 0 || daysAfter <= 0) return null;

  const oldRentHT = Math.round(revision.previousRentHT * daysBefore / totalDays * 100) / 100;
  const newRentHT = Math.round(revision.newRentHT * daysAfter / totalDays * 100) / 100;
  const oldVAT = Math.round(oldRentHT * vatRate / 100 * 100) / 100;
  const newVAT = Math.round(newRentHT * vatRate / 100 * 100) / 100;
  const effDateStr = formatDateFr(effectiveDate);

  return {
    rentHT: oldRentHT + newRentHT,
    lines: [
      {
        label: `Loyer ${lotLabel} ${separator} ${periodLabel} (avant révision, ${daysBefore}/${totalDays} j.)`,
        quantity: 1, unitPrice: oldRentHT, vatRate,
        totalHT: oldRentHT, totalVAT: oldVAT, totalTTC: oldRentHT + oldVAT,
      },
      {
        label: `Loyer ${lotLabel} ${separator} ${periodLabel} (révisé au ${effDateStr}, ${daysAfter}/${totalDays} j.)`,
        quantity: 1, unitPrice: newRentHT, vatRate,
        totalHT: newRentHT, totalVAT: newVAT, totalTTC: newRentHT + newVAT,
      },
    ],
  };
}

/**
 * Variante qui charge la révision validée de la période depuis la base.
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
  const revision = await prisma.rentRevision.findFirst({
    where: {
      leaseId,
      isValidated: true,
      effectiveDate: { gt: periodStart, lte: periodEnd },
    },
    orderBy: { effectiveDate: "asc" },
    select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
  });

  if (!revision) return null;
  return computeRevisionProrata([revision], periodStart, periodEnd, vatRate, lotLabel, periodLabel, separator);
}

/** Sélection Prisma des révisions validées nécessaires à computeRentForPeriod. */
export const validatedRevisionsSelect = {
  where: { isValidated: true },
  orderBy: { effectiveDate: "asc" as const },
  select: { effectiveDate: true, previousRentHT: true, newRentHT: true },
};
