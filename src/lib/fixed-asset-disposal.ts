/**
 * Sortie d'une immobilisation (cession ou mise au rebut) — décision du
 * 16/12/2026 « Créer le parcours ».
 *
 * Fonctions pures (testées) : dotation au prorata jusqu'à la date de sortie,
 * en centimes, avec la même règle que le plan (`buildLinearDepreciationSchedule`),
 * puis montants des écritures de sortie.
 *
 * Règle du plan : la dotation du mois i (compté depuis le mois de mise en
 * service, mois entier) vaut floor(T×(i+1)/n) − floor(T×i/n) ; le cumul après
 * k mois entiers vaut donc exactement floor(T×k/n). Le mois de sortie est
 * compté au prorata des jours (jour de sortie inclus / nombre de jours du
 * mois) : une sortie le 31/12 donne exactement le cumul du plan au 31/12.
 */

import {
  buildLinearDepreciationSchedule,
  disposalPeriodEnd,
  isServiceStartBeforeAcquisition,
  SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE,
  type DepreciationScheduleInput,
} from "@/lib/fixed-assets";

export const FIXED_ASSET_DISPOSAL_REASONS = ["SALE", "SCRAP"] as const;
export type FixedAssetDisposalReasonKey = (typeof FIXED_ASSET_DISPOSAL_REASONS)[number];

export const FIXED_ASSET_DISPOSAL_REASON_LABELS: Record<FixedAssetDisposalReasonKey, string> = {
  SALE: "Cession (vente)",
  SCRAP: "Mise au rebut",
};

/** Comptes de la sortie (plan comptable général) : préfixe cherché, puis compte créé à défaut. */
export const DISPOSAL_ACCOUNTS = {
  /** Valeurs comptables des éléments d'actif cédés (PCG 675). */
  netBookValue: { prefix: "675", code: "675000", label: "Valeurs comptables des éléments d'actif cédés", type: "6" },
  /** Produits des cessions d'éléments d'actif (PCG 775). */
  saleProceeds: { prefix: "775", code: "775000", label: "Produits des cessions d'éléments d'actif", type: "7" },
  /** Créances sur cessions d'immobilisations (PCG 462). */
  saleReceivable: { prefix: "462", code: "462000", label: "Créances sur cessions d'immobilisations", type: "4" },
} as const;

function toCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100);
}

function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Cumul des amortissements (centimes) au soir de `date` (jour civil UTC, comme
 * une date saisie « AAAA-MM-JJ »), selon la règle du plan. Zéro avant le jour
 * de mise en service.
 */
export function depreciationCentsUntil(input: DepreciationScheduleInput, date: Date): number {
  const totalCents = toCents(input.depreciableBase) - toCents(input.residualValue ?? 0);
  const months = input.durationMonths;
  if (totalCents <= 0 || !Number.isInteger(months) || months <= 0) return 0;
  const start = input.serviceStartDate;
  // Aucune dotation avant le jour de mise en service (relecture A363) : la
  // comparaison se fait au JOUR, pas au mois. Une sortie le 10/03/2026 d'un
  // bien mis en service le 20/03/2026 donnait 32,26 € (10/31 du premier mois).
  const startDay = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (day < startDay) return 0;
  const monthIndex =
    (date.getUTCFullYear() - start.getUTCFullYear()) * 12 + (date.getUTCMonth() - start.getUTCMonth());
  if (monthIndex < 0) return 0;
  if (monthIndex >= months) return totalCents;
  const fullMonths = Math.floor((totalCents * monthIndex) / months);
  const monthCents = Math.floor((totalCents * (monthIndex + 1)) / months) - fullMonths;
  const days = daysInUtcMonth(date.getUTCFullYear(), date.getUTCMonth());
  const prorata = Math.round((monthCents * date.getUTCDate()) / days);
  return Math.min(fullMonths + prorata, totalCents);
}

export type DisposalLineState = {
  id: string;
  fiscalYear: number;
  amount: number;
  status: "PLANNED" | "POSTED" | "SKIPPED";
  journalEntryId: string | null;
  /**
   * Écriture de la dotation validée (ou clôturée) : elle ne se supprime plus
   * au journal. Absent (écran, données anciennes) : statut inconnu, le message
   * présente les deux cas.
   */
  entryValidated?: boolean;
};

/**
 * Conduite à tenir quand une dotation déjà comptabilisée empêche la sortie
 * (relecture A363) : « supprimer son brouillon » est impossible si l'écriture
 * est validée — seul l'expert-comptable peut alors régulariser.
 */
function postedLineRemedy(lines: readonly DisposalLineState[]): string {
  if (lines.length > 0 && lines.every((line) => line.entryValidated === false)) {
    return "supprimez son brouillon depuis le journal (la dotation redevient « à comptabiliser »), puis enregistrez la sortie.";
  }
  if (lines.length > 0 && lines.every((line) => line.entryValidated === true)) {
    return (
      "son écriture est validée et ne se supprime plus : la sortie ne peut pas être enregistrée par l'application " +
      "tant que cette dotation n'est pas régularisée avec l'expert-comptable."
    );
  }
  return (
    "si son écriture est encore en brouillon, supprimez-le depuis le journal puis enregistrez la sortie ; " +
    "si elle est validée, elle ne se supprime plus : régularisez avec l'expert-comptable avant d'enregistrer la sortie."
  );
}

export type FixedAssetDisposalPlan = {
  disposalYear: number;
  /** Dotation complémentaire de l'année de sortie (centimes), 0 = aucune écriture. */
  complementCents: number;
  /** Cumul des amortissements à la date de sortie (centimes). */
  accumulatedCents: number;
  /** Valeur brute sortie (centimes) : base amortissable du plan. */
  grossCents: number;
  /** Valeur nette comptable à la date de sortie (centimes). */
  netBookValueCents: number;
  /** Prix de cession (centimes), null sans prix. */
  priceCents: number | null;
  /** Dotation de l'année de sortie ramenée au prorata (null : pas de dotation de cette année à modifier). */
  disposalLine: {
    id: string;
    amount: number;
    accumulatedAmount: number;
    netBookValue: number;
    /**
     * Fin de la période ramenée au prorata : jour de sortie (audit A556).
     * `null` quand la dotation est sautée (`skip`, aucun montant jusqu'à la
     * sortie, par exemple sortie avant le jour de mise en service) : sa fin
     * d'origine est conservée (relecture R13 — la fiche affichait
     * « 20/03/2026 – 10/03/2026 »).
     */
    periodEnd: Date | null;
    skip: boolean;
  } | null;
  /** Dotations des années suivantes : abandonnées (statut SKIPPED). */
  skippedLineIds: string[];
};

export class FixedAssetDisposalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixedAssetDisposalError";
  }
}

/**
 * Calcule la sortie. Lève `FixedAssetDisposalError` (message en français) si
 * le plan ne le permet pas :
 * - date de sortie antérieure à l'acquisition ;
 * - mise en service antérieure à l'acquisition (audit A554 : le cumul
 *   porterait sur une période où le bien n'était pas acquis) ;
 * - dotation d'une année antérieure non comptabilisée (à générer d'abord : elle
 *   appartient à son propre exercice) ;
 * - dotation d'une année postérieure déjà comptabilisée ;
 * - dotation de l'année de sortie déjà comptabilisée pour un montant supérieur
 *   au prorata (supprimer d'abord son brouillon s'il en est un ; une écriture
 *   validée se régularise avec l'expert-comptable).
 */
export function buildFixedAssetDisposalPlan(input: {
  asset: DepreciationScheduleInput & { acquisitionDate: Date };
  lines: readonly DisposalLineState[];
  disposalDate: Date;
  salePrice?: number | null;
}): FixedAssetDisposalPlan {
  const { asset, disposalDate } = input;
  const acquisitionDay = Date.UTC(
    asset.acquisitionDate.getUTCFullYear(),
    asset.acquisitionDate.getUTCMonth(),
    asset.acquisitionDate.getUTCDate()
  );
  if (disposalDate.getTime() < acquisitionDay) {
    throw new FixedAssetDisposalError("La date de sortie ne peut pas précéder la date d'acquisition.");
  }
  if (isServiceStartBeforeAcquisition(asset)) {
    throw new FixedAssetDisposalError(SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE);
  }
  const disposalYear = disposalDate.getUTCFullYear();
  const isPosted = (line: DisposalLineState) => line.status === "POSTED" && line.journalEntryId !== null;
  const sorted = [...input.lines].sort((a, b) => a.fiscalYear - b.fiscalYear);

  const missing = sorted.filter((line) => line.fiscalYear < disposalYear && !isPosted(line));
  if (missing.length > 0) {
    throw new FixedAssetDisposalError(
      `Générez d'abord la dotation ${missing.map((line) => line.fiscalYear).join(", ")} depuis le registre : ` +
        "elle appartient à son propre exercice et doit être comptabilisée avant la sortie."
    );
  }
  const postedAfter = sorted.filter((line) => line.fiscalYear > disposalYear && isPosted(line));
  if (postedAfter.length > 0) {
    throw new FixedAssetDisposalError(
      `La dotation ${postedAfter.map((line) => line.fiscalYear).join(", ")} est déjà comptabilisée alors qu'elle suit la date de sortie : ` +
        postedLineRemedy(postedAfter)
    );
  }

  const accumulatedCents = depreciationCentsUntil(asset, disposalDate);
  const grossCents = toCents(asset.depreciableBase);
  const yearLine = sorted.find((line) => line.fiscalYear === disposalYear) ?? null;
  const postedCents = sorted
    .filter((line) => line.fiscalYear <= disposalYear && isPosted(line))
    .reduce((sum, line) => sum + toCents(line.amount), 0);
  const complementCents = accumulatedCents - postedCents;
  if (complementCents < 0) {
    throw new FixedAssetDisposalError(
      `La dotation ${disposalYear} est déjà comptabilisée pour un montant supérieur au cumul jusqu'à la sortie : ` +
        postedLineRemedy(sorted.filter((line) => line.fiscalYear === disposalYear && isPosted(line)))
    );
  }

  let disposalLine: FixedAssetDisposalPlan["disposalLine"] = null;
  if (yearLine && !isPosted(yearLine)) {
    const previousCents = postedCents;
    const amountCents = accumulatedCents - previousCents;
    disposalLine = {
      id: yearLine.id,
      amount: amountCents / 100,
      accumulatedAmount: accumulatedCents / 100,
      netBookValue: (grossCents - accumulatedCents) / 100,
      periodEnd: amountCents === 0 ? null : disposalPeriodEnd(disposalDate),
      skip: amountCents === 0,
    };
  } else if (complementCents > 0) {
    // Aucune dotation de l'année à porter le complément (plan incohérent).
    throw new FixedAssetDisposalError(
      `Aucune dotation ${disposalYear} du plan ne peut recevoir la dotation jusqu'à la sortie : régularisez avec l'expert-comptable.`
    );
  }

  const priceCents = input.salePrice != null && input.salePrice > 0 ? toCents(input.salePrice) : null;
  return {
    disposalYear,
    complementCents,
    accumulatedCents,
    grossCents,
    netBookValueCents: grossCents - accumulatedCents,
    priceCents,
    disposalLine,
    skippedLineIds: sorted
      .filter((line) => line.fiscalYear > disposalYear && !isPosted(line) && line.status !== "SKIPPED")
      .map((line) => line.id),
  };
}

export type DisposalEntryLine = { accountId: string; debit: number; credit: number; label: string };

/**
 * Lignes de l'écriture de sortie de l'actif : amortissements (28) au débit
 * pour le cumul, valeur nette comptable (675) au débit, valeur brute (2) au
 * crédit. Les montants nuls sont omis (une ligne porte un montant).
 */
export function buildDisposalExitLines(input: {
  plan: Pick<FixedAssetDisposalPlan, "accumulatedCents" | "netBookValueCents" | "grossCents">;
  assetAccountId: string;
  depreciationAccountId: string;
  netBookValueAccountId: string;
  assetName: string;
}): DisposalEntryLine[] {
  const { plan } = input;
  const lines: DisposalEntryLine[] = [];
  if (plan.accumulatedCents > 0) {
    lines.push({
      accountId: input.depreciationAccountId,
      debit: plan.accumulatedCents / 100,
      credit: 0,
      label: `Amortissements cumulés - ${input.assetName}`,
    });
  }
  if (plan.netBookValueCents > 0) {
    lines.push({
      accountId: input.netBookValueAccountId,
      debit: plan.netBookValueCents / 100,
      credit: 0,
      label: `Valeur nette comptable - ${input.assetName}`,
    });
  }
  lines.push({
    accountId: input.assetAccountId,
    debit: 0,
    credit: plan.grossCents / 100,
    label: `Sortie de l'actif - ${input.assetName}`,
  });
  return lines;
}

/** Lignes du produit de cession : créance (462) au débit, produit (775) au crédit. */
export function buildDisposalSaleLines(input: {
  priceCents: number;
  receivableAccountId: string;
  proceedsAccountId: string;
  assetName: string;
}): DisposalEntryLine[] {
  return [
    {
      accountId: input.receivableAccountId,
      debit: input.priceCents / 100,
      credit: 0,
      label: `Créance de cession - ${input.assetName}`,
    },
    {
      accountId: input.proceedsAccountId,
      debit: 0,
      credit: input.priceCents / 100,
      label: `Produit de cession - ${input.assetName}`,
    },
  ];
}

/**
 * Annulation d'une sortie : valeurs du plan d'origine à restaurer pour la
 * dotation de l'année de sortie et les années suivantes (le plan est
 * déterministe : il se recalcule depuis les paramètres de l'immobilisation),
 * fin de période comprise (audit A556 : la sortie la ramène au jour de sortie).
 */
export function restoredLinesAfterDisposal(
  asset: DepreciationScheduleInput,
  disposalYear: number
): Map<number, { amount: number; accumulatedAmount: number; netBookValue: number; periodEnd: Date }> {
  const restored = new Map<number, { amount: number; accumulatedAmount: number; netBookValue: number; periodEnd: Date }>();
  for (const line of buildLinearDepreciationSchedule(asset)) {
    if (line.fiscalYear >= disposalYear) {
      restored.set(line.fiscalYear, {
        amount: line.amount,
        accumulatedAmount: line.accumulatedAmount,
        netBookValue: line.netBookValue,
        periodEnd: line.periodEnd,
      });
    }
  }
  return restored;
}

/** Compte du plan comptable dont le code commence par le préfixe (le plus court, puis le plus petit). */
export function pickAccountByPrefix<T extends { code: string }>(accounts: readonly T[], prefix: string): T | null {
  return (
    [...accounts]
      .filter((account) => account.code.startsWith(prefix))
      .sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code))[0] ?? null
  );
}
