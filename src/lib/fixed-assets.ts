import { getAccountingDateParts } from "@/lib/accounting-dates";

export type DepreciationScheduleInput = {
  depreciableBase: number;
  residualValue?: number;
  serviceStartDate: Date;
  durationMonths: number;
};

export type DepreciationScheduleLine = {
  fiscalYear: number;
  periodStart: Date;
  periodEnd: Date;
  amount: number;
  accumulatedAmount: number;
  netBookValue: number;
};

export type FixedAssetCategoryPreset = {
  label: string;
  defaultDurationMonths: number;
  assetAccountPrefix: string;
  depreciationAccountPrefix: string;
};

export const REAL_ESTATE_FIXED_ASSET_PRESETS: Record<string, FixedAssetCategoryPreset> = {
  STRUCTURE: {
    label: "Structure / gros oeuvre",
    defaultDurationMonths: 600,
    assetAccountPrefix: "2131",
    depreciationAccountPrefix: "28131",
  },
  FACADE_TOITURE: {
    label: "Façade, toiture, clos et couvert",
    defaultDurationMonths: 300,
    assetAccountPrefix: "2131",
    depreciationAccountPrefix: "28131",
  },
  INSTALLATIONS_TECHNIQUES: {
    label: "Installations techniques",
    defaultDurationMonths: 180,
    assetAccountPrefix: "2132",
    depreciationAccountPrefix: "28132",
  },
  AGENCEMENTS_AMENAGEMENTS: {
    label: "Agencements et aménagements",
    defaultDurationMonths: 120,
    assetAccountPrefix: "2132",
    depreciationAccountPrefix: "28132",
  },
  MOBILIER_EQUIPEMENTS: {
    label: "Mobilier et équipements",
    defaultDurationMonths: 84,
    assetAccountPrefix: "218",
    depreciationAccountPrefix: "2818",
  },
  TRAVAUX_COPROPRIETE: {
    label: "Travaux de copropriété immobilisés",
    defaultDurationMonths: 180,
    assetAccountPrefix: "2132",
    depreciationAccountPrefix: "28132",
  },
  AUTRE: {
    label: "Autre immobilisation",
    defaultDurationMonths: 120,
    assetAccountPrefix: "2",
    depreciationAccountPrefix: "28",
  },
};

function toCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100);
}

function startOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function endOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 23, 59, 59, 999));
}

function addMonths(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

/**
 * Date comptable d'une dotation (A117, audit Codex) : le JOUR CIVIL de fin de
 * période, à minuit UTC — comme une date saisie « AAAA-MM-JJ ». Le plan
 * stocke la fin de période au dernier jour du mois à 23:59:59.999 UTC, soit
 * le lendemain à Paris : une dotation « 31/12/2026 » était lue 01/01/2027 et
 * refusée par un exercice clos au 31/12/2026. Minuit UTC se lit le même jour
 * au calendrier parisien (`accounting-dates.ts`).
 */
export function depreciationEntryDate(periodEnd: Date): Date {
  return new Date(Date.UTC(periodEnd.getUTCFullYear(), periodEnd.getUTCMonth(), periodEnd.getUTCDate()));
}

/**
 * Plan d'amortissement linéaire mensuel, regroupé par année civile.
 *
 * Calcul en CENTIMES ENTIERS (A120, audit Codex) : la dotation du mois i vaut
 * floor(total × (i+1) / n) − floor(total × i / n). Chaque dotation est donc
 * positive ou nulle, ne dépasse jamais la valeur restant à amortir, et la
 * somme des dotations égale exactement la base amortissable (base − valeur
 * résiduelle). L'ancien arrondi mensuel (1 005 € sur 600 mois : 1,68 € au lieu
 * de 1,675 €) dépassait la base avant la fin et rendait la VNC et la dernière
 * dotation négatives.
 */
export function buildLinearDepreciationSchedule(input: DepreciationScheduleInput): DepreciationScheduleLine[] {
  const baseCents = toCents(input.depreciableBase);
  const residualCents = toCents(input.residualValue ?? 0);
  const totalCents = baseCents - residualCents;
  if (totalCents <= 0) return [];
  if (!Number.isInteger(input.durationMonths) || input.durationMonths <= 0) return [];

  const months = input.durationMonths;
  const serviceStartMonth = startOfMonth(input.serviceStartDate);
  const byYear = new Map<number, { periodStart: Date; periodEnd: Date; cents: number }>();

  for (let index = 0; index < months; index += 1) {
    const monthStart = addMonths(serviceStartMonth, index);
    const year = monthStart.getUTCFullYear();
    const current = byYear.get(year);
    const periodStart = index === 0 ? new Date(input.serviceStartDate) : monthStart;
    const periodEnd = endOfMonth(monthStart);
    const cents = Math.floor((totalCents * (index + 1)) / months) - Math.floor((totalCents * index) / months);

    if (current) {
      current.periodEnd = periodEnd;
      current.cents += cents;
    } else {
      byYear.set(year, { periodStart, periodEnd, cents });
    }
  }

  let accumulatedCents = 0;
  return [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([fiscalYear, line], index, lines) => {
      const remainingCents = totalCents - accumulatedCents;
      const isLast = index === lines.length - 1;
      // Plafond : jamais plus que le reste à amortir ; la dernière absorbe le reliquat.
      const cents = isLast ? remainingCents : Math.min(line.cents, remainingCents);
      accumulatedCents += cents;
      return {
        fiscalYear,
        periodStart: line.periodStart,
        periodEnd: line.periodEnd,
        amount: cents / 100,
        accumulatedAmount: accumulatedCents / 100,
        netBookValue: (baseCents - accumulatedCents) / 100,
      };
    });
}

/**
 * Dotations rattachées à un exercice RÉEL (audit A365, 16/12/2026) : celles
 * dont l'écriture tombe dans l'exercice. L'écriture d'une dotation est datée
 * du jour civil de sa fin de période (`depreciationEntryDate`, jour UTC de
 * `periodEnd`) et l'exercice qui couvre ce jour la reçoit
 * (`fiscalYearCoversDateWhere`). Le contrôle de clôture filtrait le DÉBUT de
 * période : pour un exercice du 01/07/2026 au 30/06/2027, la dotation du
 * 01/01 au 31/12/2026 était ignorée (« toutes les dotations sont postées »)
 * alors que sa génération l'y rattache. Même règle pour le contrôle et la
 * génération, y compris pour les dotations sans écriture.
 */
export function depreciationLinesInFiscalYearWhere(fiscalYear: { startDate: Date; endDate: Date }): {
  periodEnd: { gte: Date; lt: Date };
} {
  const start = getAccountingDateParts(fiscalYear.startDate);
  const end = getAccountingDateParts(fiscalYear.endDate);
  return {
    periodEnd: {
      gte: new Date(Date.UTC(start.year, start.month - 1, start.day)),
      lt: new Date(Date.UTC(end.year, end.month - 1, end.day + 1)),
    },
  };
}
