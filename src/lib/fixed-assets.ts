import { getAccountingDateParts, isDateInFiscalYear } from "@/lib/accounting-dates";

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

/** Jour civil UTC d'une date (comme une date saisie « AAAA-MM-JJ »), en millisecondes. */
function utcDayValue(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Chronologie acquisition / mise en service (audit A554, 16/12/2026) : une
 * dotation ne porte que sur la période postérieure à l'acquisition. Le plan
 * part de la mise en service (règle du prorata au mois inchangée) ; une mise
 * en service ANTÉRIEURE à l'acquisition faisait amortir un bien pas encore
 * acquis (acquisition au 01/01/2027, mise en service au 01/01/2026, 12 000 €
 * sur 24 mois : brouillon de 6 000 € daté du 31/12/2026). Comparaison au JOUR
 * civil, comme `depreciationCentsUntil`. La reprise d'un plan commencé avant
 * l'achat n'est pas prise en charge (point à trancher).
 */
export function isServiceStartBeforeAcquisition(input: { acquisitionDate: Date; serviceStartDate: Date }): boolean {
  return utcDayValue(input.serviceStartDate) < utcDayValue(input.acquisitionDate);
}

/**
 * Messages de chronologie (décision du 16/12/2026 « Message explicatif » ;
 * relecture R14 du 17/12/2026). Le refus strict reste en place.
 * - Définition des deux dates : commune à tous les messages.
 * - « Corrigez l'une des deux dates » et l'exemple : refus à la CRÉATION
 *   seulement (les dates d'un plan enregistré ne se modifient pas dans
 *   l'application). L'exemple suit la définition : on indique la date
 *   d'acquisition réelle, jamais une mise en service reportée.
 * - Plan déjà enregistré (génération, sortie, fiche, clôture) : marche à
 *   suivre avec l'expert-comptable.
 */
export const SERVICE_START_AND_ACQUISITION_DATES_DEFINITION =
  "La date de mise en service est la date de réception ou de transfert du bien (procès-verbal de réception) ; " +
  "la date d'acquisition, souvent préremplie depuis la facture, peut lui être postérieure.";

const SERVICE_START_BEFORE_ACQUISITION_CORRECTION =
  "Pour enregistrer le plan, corrigez l'une des deux dates. Exemple : des travaux réceptionnés le 15/11 et facturés le 10/12 " +
  "donnent une acquisition préremplie au 10/12, après la mise en service du 15/11 : indiquez la date d'acquisition réelle " +
  "(date de transfert, souvent la réception : ici le 15/11).";

export const SERVICE_START_BEFORE_ACQUISITION_PLAN_PROCEDURE =
  "Les dates d'une immobilisation déjà enregistrée ne se modifient pas dans l'application. Avec l'expert-comptable, " +
  "vérifiez les deux dates sur la facture et le procès-verbal de réception, puis saisissez au journal, en opérations " +
  "diverses (681 / 28), la dotation réellement due, aucune avant le mois d'acquisition ; ne reprenez pas les montants " +
  "du plan, calculés depuis une date erronée.";

export const SERVICE_START_BEFORE_ACQUISITION_MESSAGE =
  "La date de mise en service ne peut pas précéder la date d'acquisition : aucune dotation ne porte sur une période antérieure à l'acquisition. " +
  SERVICE_START_AND_ACQUISITION_DATES_DEFINITION + " " +
  SERVICE_START_BEFORE_ACQUISITION_CORRECTION;

/** Message des plans déjà enregistrés avec une mise en service antérieure à l'acquisition (A554). */
export const SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE =
  "La date de mise en service de cette immobilisation précède la date d'acquisition : son plan ferait porter des dotations sur une période antérieure à l'acquisition, aucune dotation ni sortie n'est donc générée par l'application. " +
  SERVICE_START_AND_ACQUISITION_DATES_DEFINITION + " " +
  SERVICE_START_BEFORE_ACQUISITION_PLAN_PROCEDURE;

/** Toast du bouton « Générer » (relecture R14) : court, l'explication est sur la fiche. */
export const SERVICE_START_BEFORE_ACQUISITION_PLAN_SHORT_MESSAGE =
  "Dotation non générée : mise en service antérieure à l'acquisition. La fiche de l'immobilisation explique la marche à suivre.";

/**
 * Décision du 17/12/2026 « Refuser la création » : années des exercices CLOS
 * dans lesquels tomberait une dotation du plan (jour de l'écriture =
 * `depreciationEntryDate`, exercice qui couvre ce jour, bornes incluses — la
 * règle de la génération). Une telle dotation ne pourrait jamais être passée
 * en écriture, et l'exercice clos ne la réclamerait plus. Dotations de
 * montant nul ignorées.
 */
export function closedFiscalYearsOfSchedule(
  schedule: ReadonlyArray<{ periodEnd: Date; amount: number }>,
  fiscalYears: ReadonlyArray<{ year: number; startDate: Date; endDate: Date; isClosed: boolean }>
): number[] {
  const years = new Set<number>();
  for (const line of schedule) {
    if (Math.round(line.amount * 100) <= 0) continue; // règle des centimes de la génération
    const entryDate = depreciationEntryDate(line.periodEnd);
    for (const fiscalYear of fiscalYears) {
      if (fiscalYear.isClosed && isDateInFiscalYear(entryDate, fiscalYear)) years.add(fiscalYear.year);
    }
  }
  return [...years].sort((a, b) => a - b);
}

export function closedFiscalYearCreationMessage(years: readonly number[]): string {
  return (
    `Le plan de cette immobilisation comporte des dotations dans un exercice clôturé (${years.join(", ")}) : ` +
    "elles ne pourraient jamais être passées en écriture, la création est refusée. " +
    "Si le bien était déjà en service pendant cet exercice, reprenez le bien avec l'expert-comptable " +
    "(dotations des exercices clos à régulariser sur l'exercice ouvert) ; si sa mise en service est réellement " +
    "postérieure à la clôture, indiquez cette date (mise en service postérieure à la clôture)."
  );
}

/**
 * Dotation annuelle indicative du formulaire (audit A555, 16/12/2026) :
 * dotation d'une année entière du plan réel, calculée par
 * `buildLinearDepreciationSchedule` (base diminuée de la valeur résiduelle,
 * arrondis en centimes du plan). L'ancienne estimation (base / durée × 12)
 * ignorait la valeur résiduelle : 1 200 € affichés pour 12 000 € − 3 000 €
 * sur 120 mois, alors que le plan compte 900 € par an. Durée inférieure à un
 * an : la totalité à amortir.
 */
export function annualDepreciationEstimate(input: Omit<DepreciationScheduleInput, "serviceStartDate">): number {
  const [firstYear] = buildLinearDepreciationSchedule({
    ...input,
    serviceStartDate: new Date(Date.UTC(2000, 0, 1)),
  });
  return firstYear?.amount ?? 0;
}

/**
 * Fin de la dotation ramenée au prorata d'une sortie (audit A556) : fin du
 * jour civil de sortie, même convention que le plan (23:59:59.999 UTC), si
 * bien que `depreciationEntryDate` redonne le jour de sortie, date de
 * l'écriture.
 */
export function disposalPeriodEnd(disposalDate: Date): Date {
  return new Date(utcDayValue(disposalDate) + 86_400_000 - 1);
}

const civilDayFormat = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * Période d'une dotation affichée au JOUR CIVIL (audit A556) : la fin de
 * période est stockée à 23:59:59.999 UTC, que le formatage au fuseau de Paris
 * affichait au lendemain (31/12/2027 lu 01/01/2028).
 */
export function depreciationPeriodLabel(line: { periodStart: Date; periodEnd: Date }): string {
  return `${civilDayFormat.format(new Date(utcDayValue(line.periodStart)))} – ${civilDayFormat.format(new Date(utcDayValue(line.periodEnd)))}`;
}
