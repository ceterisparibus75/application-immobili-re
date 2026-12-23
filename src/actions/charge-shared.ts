import { allocationLabels, isResidentialLease, mobilityWarning } from "@/lib/charge-statement-rules";
import { isManualReview, reviewBlocked, matchesReviewYear } from "@/lib/charge-year";
import type { Prisma } from "@/generated/prisma/client";
// Helpers de calcul + types — pas de "use server".

import { lotChargesAtCents, type LotCharge } from "@/lib/charge-lots";
import { prisma } from "@/lib/prisma";
import { holdersForPeriod, lotAmendmentsSelect, lotSegmentsForPeriod } from "@/lib/lease-state-at";
import { addParisDays, toParisDay, parisMonthStart } from "@/lib/paris-date";
import { computePeriodOccupancy, leaseOccupancyEnd, leaseOccupancyStart } from "@/lib/rent-period";
import {
  CREDIT_NOTE_NOT_EMITTED_STATUSES,
  invoiceNetDue,
  invoiceOutstanding,
  type OutstandingInvoice,
} from "@/lib/invoice-outstanding";
import { ALLOCATION_KEY_TOLERANCE, allocationKeyTotal, distributeCents, lotsMissingFromKey, normalizedKeyShare } from "@/lib/charge-allocation";

export const MS_PER_DAY = 1000 * 60 * 60 * 24;

export type ChargePeriodLike = {
  amount: number;
  date: Date;
  periodStart?: Date | null;
  periodEnd?: Date | null;
};

export type ChargeProvisionLike = {
  monthlyAmount: number;
  startDate: Date;
  endDate?: Date | null;
};

export type AllocationCategoryLike = {
  allocationMethod: string;
  allocationKeys?: Array<{
    entries: Array<{ lotId: string; percentage: number }>;
  }>;
};

export type AllocationLeaseLike = {
  lotId?: string | null;
  lot: {
    id?: string;
    area: number;
    commonShares?: number | null;
  };
};

export type ChargeNatureLike = "PROPRIETAIRE" | "RECUPERABLE" | "MIXTE" | string;

/**
 * Jour civil Europe/Paris de `date` (A13, 17/12/2026). Les getters locaux du
 * processus (UTC en production) lisaient une charge datée du 01/07 à 00:00
 * heure de Paris (30/06 22:00 UTC) au 30/06 : elle était imputée au
 * locataire sorti le 30/06. Même convention que `toParisDay` (minuit local
 * portant le jour parisien), donc les calculs de jours restent inchangés.
 */
export function dayStart(date: Date): Date {
  return toParisDay(date);
}

export function inclusiveDays(start: Date, end: Date): number {
  const startTime = dayStart(start).getTime();
  const endTime = dayStart(end).getTime();
  // Arrondi (et non troncature) : un passage à l'heure d'été retire une heure
  // à l'écart et faisait perdre un jour aux périodes couvrant fin mars.
  return Math.max(0, Math.round((endTime - startTime) / MS_PER_DAY) + 1);
}

export function dateOnlyIso(date: Date): string {
  const normalized = dayStart(date);
  const month = String(normalized.getMonth() + 1).padStart(2, "0");
  const day = String(normalized.getDate()).padStart(2, "0");
  return `${normalized.getFullYear()}-${month}-${day}`;
}

export function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function overlapDays(startA: Date, endA: Date, startB: Date, endB: Date): number {
  const start = new Date(Math.max(dayStart(startA).getTime(), dayStart(startB).getTime()));
  const end = new Date(Math.min(dayStart(endA).getTime(), dayStart(endB).getTime()));
  return inclusiveDays(start, end);
}

export function inclusiveMonths(start: Date, end: Date): number {
  if (dayStart(end) < dayStart(start)) return 0;
  return Math.max(0, (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() + 1);
}

export function chargeAmountForPeriod(charge: ChargePeriodLike, periodStart: Date, periodEnd: Date): number {
  const chargeStart = charge.periodStart ?? charge.date;
  const chargeEnd = charge.periodEnd ?? charge.date;
  const totalDays = inclusiveDays(chargeStart, chargeEnd);
  if (totalDays === 0) return 0;

  const coveredDays = overlapDays(chargeStart, chargeEnd, periodStart, periodEnd);
  return charge.amount * (coveredDays / totalDays);
}

export function provisionAmountForPeriod(provision: ChargeProvisionLike, periodStart: Date, periodEnd: Date): number {
  const start = new Date(Math.max(dayStart(provision.startDate).getTime(), dayStart(periodStart).getTime()));
  const rawEnd = provision.endDate ?? periodEnd;
  const end = new Date(Math.min(dayStart(rawEnd).getTime(), dayStart(periodEnd).getTime()));
  return provision.monthlyAmount * inclusiveMonths(start, end);
}

export function recoverableRateFor(nature: ChargeNatureLike, recoverableRate?: number | null): number {
  if (nature === "PROPRIETAIRE") return 0;
  if (nature === "RECUPERABLE") return 1;
  return (recoverableRate ?? 50) / 100;
}

export function allocationRateForCategory(
  category: AllocationCategoryLike,
  lease: AllocationLeaseLike,
  totals: { totalTantiemes: number; totalSurface: number; nbLots: number }
): number {
  if ((category.allocationMethod === "PERSONNALISE" || category.allocationMethod === "COMPTEUR") && (category.allocationKeys?.length ?? 0) > 0) {
    const key = category.allocationKeys![0]!;
    const lotId = lease.lotId ?? lease.lot.id;
    return lotId ? normalizedKeyShare(key.entries, lotId) : 0;
  }

  if (category.allocationMethod === "SURFACE" && totals.totalSurface > 0) {
    return lease.lot.area / totals.totalSurface;
  }

  if (category.allocationMethod === "NB_LOTS" && totals.nbLots > 0) {
    return 1 / totals.nbLots;
  }

  if (totals.totalTantiemes > 0 && (lease.lot.commonShares ?? 0) > 0) {
    return (lease.lot.commonShares ?? 0) / totals.totalTantiemes;
  }

  if (totals.totalSurface > 0) {
    return lease.lot.area / totals.totalSurface;
  }

  return totals.nbLots > 0 ? 1 / totals.nbLots : 0;
}

// ─── Catégories de charges ────────────────────────────────────────────────────

// ─── Document de régularisation (B5) ──────────────────────────────────────────

/**
 * Montants de la régularisation. Les charges récupérables suivent le régime de
 * TVA du loyer (accessoire du loyer) : TVA au taux du bail si le bail y est
 * soumis, sinon aucune. `balance` est HT.
 */
export function regularizationAmounts(balanceHT: number, lease: { vatApplicable: boolean; vatRate: number }) {
  const vatRate = lease.vatApplicable ? lease.vatRate : 0;
  const totalHT = roundMoney(balanceHT);
  const totalVAT = roundMoney(totalHT * vatRate / 100);
  return { vatRate, totalHT, totalVAT, totalTTC: roundMoney(totalHT + totalVAT) };
}

// ─── Taxe foncière et baux d'habitation (B15) ─────────────────────────────────

export { isResidentialLease };

function normalizeLabel(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Catégorie « taxe foncière » hors TEOM. La taxe d'enlèvement des ordures
 * ménagères est récupérable (décret n° 87-713, annexe VIII) ; la taxe
 * foncière elle-même ne l'est jamais sur un locataire d'habitation.
 */
export function isTaxeFonciereCategory(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = normalizeLabel(name);
  // Une mention de TEOM ne suffit pas à isoler sa part dans un poste mixte.
  if (/\bpart\s+(?:teom|ordures menageres)\s*$/.test(n) && !/[+&]|\bet\b/.test(n)) return false;
  return /\btaxes?\s+foncieres?\b|\b(?:tfpb|tf)\b/.test(n);
}

export function taxeFonciereHabitationWarning(categoryName: string, tenantLabel: string): string {
  return `Catégorie « ${categoryName} » exclue pour ${tenantLabel} : la taxe foncière n'est pas récupérable sur un locataire d'habitation (loi n° 89-462 art. 23, décret n° 87-713) ; seule la taxe d'enlèvement des ordures ménagères (TEOM) l'est. Créez une catégorie TEOM distincte pour la refacturer.`;
}

// ─── Régularisation annuelle : calcul unique (B4) ─────────────────────────────

export type RegularizationCategory = {
  id?: string;
  name: string;
  nature: ChargeNatureLike;
  recoverableRate?: number | null;
  allocationMethod: string;
  allocationKeys?: Array<{ entries: Array<{ lotId: string; percentage: number }> }>;
};

export type RegularizationCharge = ChargePeriodLike & {
  id?: string;
  categoryId?: string;
  category: RegularizationCategory;
};

export type RegularizationLot = { id: string; area: number; commonShares?: number | null; number?: string | null };

export type RegularizationLease = {
  id: string;
  leaseType?: string | null;
  status?: string | null;
  startDate: Date;
  entryDate?: Date | null;
  endDate?: Date | null;
  exitDate?: Date | null;
  /** Lots de l'immeuble loués par ce bail (lot principal + lots secondaires). */
  lotIds: string[];
  /**
   * Lots en vigueur par sous-période (A90, `lotSegmentsForPeriod` de
   * `lease-state-at.ts`) : un lot ajouté ou retiré par avenant ne compte que
   * sur ses jours de location. À défaut, `lotIds` vaut pour toute la période.
   */
  lotSegments?: Array<{ start: Date; end: Date; lotIds: string[] }>;
  /** Provisions HT réellement appelées sur la période (factures validées). */
  calledProvisions: number;
  tenantLabel?: string;
};

export type RegularizationCategoryDetail = {
  sourceIds?: string[];
  categoryName: string;
  nature: string;
  totalAmount: number;
  recoverableAmount: number;
  allocationMethod: string;
  allocationRate: number;
  tenantShare: number;
  excludedReason?: string;
};

export type LeaseRegularizationResult = {
  lotCharges?: LotCharge[];
  leaseId: string;
  occupancyStart: Date;
  occupancyEnd: Date;
  prorataDays: number;
  totalCharges: number;
  totalProvisions: number;
  balance: number;
  shareRatio: number;
  lotShares: number;
  totalShares: number;
  categories: RegularizationCategoryDetail[];
  warnings: string[];
};

export type BuildingTotals = { totalTantiemes: number; totalSurface: number; nbLots: number };

/** Totaux de répartition sur TOUS les lots de l'immeuble, vacants compris. */
export function buildingTotals(lots: RegularizationLot[]): BuildingTotals {
  return {
    totalTantiemes: lots.reduce((s, l) => s + (l.commonShares ?? 0), 0),
    totalSurface: lots.reduce((s, l) => s + (l.area ?? 0), 0),
    nbLots: lots.length,
  };
}

/**
 * Quote-part (0..1) d'UN lot pour une catégorie. Le dénominateur couvre tous
 * les lots de l'immeuble (ou de la clé) : la part des lots vacants reste à la
 * charge du bailleur.
 */
function effectiveMethod(category: AllocationCategoryLike, totals: BuildingTotals) {
  const method = category.allocationMethod;
  if ((method === "PERSONNALISE" || method === "COMPTEUR") && category.allocationKeys?.length) return method;
  if (method === "NB_LOTS") return method;
  if (method !== "SURFACE" && totals.totalTantiemes > 0) return "TANTIEME";
  return totals.totalSurface > 0 ? "SURFACE" : "NB_LOTS";
}

export function lotAllocationRate(
  category: Pick<RegularizationCategory, "allocationMethod" | "allocationKeys">,
  lot: RegularizationLot,
  totals: BuildingTotals
): number {
  const keys = category.allocationKeys ?? [];
  const method = effectiveMethod(category, totals);
  if (method === "PERSONNALISE" || method === "COMPTEUR") {
    // Parts normalisées à 100 % (A95) : une clé à 50,2 % + 50,2 % ne répartit
    // pas 100,4 % de la charge.
    return normalizedKeyShare(keys[0]!.entries, lot.id);
  }
  if (method === "SURFACE") return (lot.area ?? 0) / totals.totalSurface;
  if (method === "TANTIEME") return (lot.commonShares ?? 0) / totals.totalTantiemes;
  return totals.nbLots > 0 ? 1 / totals.nbLots : 0;
}

/**
 * Avertissements sur les clés personnalisées (A95, A96 — 17/12/2026) : lots
 * de l'immeuble absents de la clé (part nulle, typiquement un lot créé depuis)
 * et somme différente de 100 % (clé historique, normalisée au calcul).
 */
export function allocationKeyWarnings(
  categories: Array<Pick<RegularizationCategory, "name" | "nature" | "allocationMethod" | "allocationKeys">>,
  buildingLots: RegularizationLot[]
): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const category of categories) {
    if (category.nature === "PROPRIETAIRE" || seen.has(category.name)) continue;
    if (category.allocationMethod !== "PERSONNALISE" && category.allocationMethod !== "COMPTEUR") continue;
    const key = category.allocationKeys?.[0];
    if (!key) continue;
    seen.add(category.name);
    const missing = lotsMissingFromKey(key.entries, buildingLots.map((l) => l.id));
    if (missing.length > 0) {
      const labels = missing.map((id) => {
        const number = buildingLots.find((l) => l.id === id)?.number;
        return number ? `lot ${number}` : "un lot";
      });
      warnings.push(
        `Clé de répartition « ${category.name} » : ${labels.join(", ")} ne figure${missing.length > 1 ? "nt" : ""} pas dans la clé et ne reçoi${missing.length > 1 ? "vent" : "t"} aucune part. Mettez la clé à jour.`
      );
    }
    const total = allocationKeyTotal(key.entries);
    if (Math.abs(total - 100) > ALLOCATION_KEY_TOLERANCE) {
      warnings.push(
        `Clé de répartition « ${category.name} » : la somme des parts fait ${total.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} % ; les parts ont été ramenées à 100 % pour le calcul. Corrigez la clé.`
      );
    }
  }
  return warnings;
}

/** Jours d'occupation d'un bail dans la période, ou null s'il n'y en a aucun. */
export function leaseOccupancyInPeriod(
  lease: Pick<RegularizationLease, "startDate" | "entryDate" | "endDate" | "exitDate" | "status">,
  periodStart: Date,
  periodEnd: Date
): { start: Date; end: Date; days: number } | null {
  // Bornes ramenées au jour civil parisien.
  const occupancy = computePeriodOccupancy(dayStart(periodStart), dayStart(periodEnd), leaseOccupancyStart(lease), leaseOccupancyEnd(lease));
  if (!occupancy.occupiedStart || !occupancy.occupiedEnd) return null;
  return { start: occupancy.occupiedStart, end: occupancy.occupiedEnd, days: occupancy.occupiedDays };
}

/**
 * Régularisation des charges d'un immeuble pour une période — calcul pur,
 * partagé par `generateAnnualChargeReport` (écran) et `autoRegularizeCharges`.
 *
 *  - répartition sur tous les lots de l'immeuble ou de la clé (vacants inclus) ;
 *  - occupation réelle de chaque bail (entrée, sortie effective ou résiliation ;
 *    tacite reconduction et contentieux = toujours occupé) ;
 *  - tous les lots du bail situés dans l'immeuble (lots secondaires inclus) ;
 *  - provisions = montants réellement appelés (fournis par l'appelant) ;
 *  - taxe foncière jamais récupérée sur un bail d'habitation (seule la TEOM).
 */
export function computeBuildingRegularization(input: {
  periodStart: Date;
  periodEnd: Date;
  charges: RegularizationCharge[];
  buildingLots: RegularizationLot[];
  leases: RegularizationLease[];
}): { results: LeaseRegularizationResult[]; warnings: string[] } {
  const { periodStart, periodEnd, charges, buildingLots, leases } = input;
  const totals = buildingTotals(buildingLots);
  const lotsById = new Map(buildingLots.map((l) => [l.id, l]));
  const warnings: string[] = [];

  const byCategory = new Map<string, { category: RegularizationCategory; charges: RegularizationCharge[] }>();
  for (const charge of charges) {
    const key = `${charge.categoryId ?? charge.category.id ?? ""}|${charge.category.name}|${charge.category.nature}`;
    const group = byCategory.get(key) ?? { category: charge.category, charges: [] };
    group.charges.push(charge);
    byCategory.set(key, group);
  }

  warnings.push(...allocationKeyWarnings([...byCategory.values()].map((g) => g.category), buildingLots));

  const results: LeaseRegularizationResult[] = [];
  for (const lease of leases) {
    const occupancy = leaseOccupancyInPeriod(lease, periodStart, periodEnd);
    if (!occupancy) continue;

    if (lease.leaseType === "MOBILITE") {
      warnings.push((lease.tenantLabel ?? lease.id) + " · " + mobilityWarning);
      continue;
    }

    const lotsOf = (ids: string[]) => [...new Set(ids)]
      .map((id) => lotsById.get(id))
      .filter((lot): lot is RegularizationLot => !!lot);
    const leaseLots = lotsOf(lease.lotIds);
    // Sous-périodes d'occupation à composition constante (A90).
    const segments = (lease.lotSegments && lease.lotSegments.length > 0
      ? lease.lotSegments
      : [{ start: occupancy.start, end: occupancy.end, lotIds: lease.lotIds }])
      .map((seg) => ({
        start: dayStart(seg.start) > occupancy.start ? dayStart(seg.start) : occupancy.start,
        end: dayStart(seg.end) < occupancy.end ? dayStart(seg.end) : occupancy.end,
        lots: lotsOf(seg.lotIds),
      }))
      .filter((seg) => seg.end >= seg.start);
    const lotShares = (segments[segments.length - 1]?.lots ?? leaseLots).reduce((s, l) => s + (l.commonShares ?? 0), 0);
    const residential = isResidentialLease(lease.leaseType);
    const tenantLabel = lease.tenantLabel ?? "ce locataire";
    const leaseWarnings: string[] = [];

    const rawLots = new Map<string, number>();
    for (const segment of segments) for (const lot of segment.lots) rawLots.set(lot.id, 0);
    let totalTenantShare = 0;
    const categories: RegularizationCategoryDetail[] = [];
    for (const { category, charges: catCharges } of byCategory.values()) {
      if (category.nature === "PROPRIETAIRE") continue;

      const totalAmount = catCharges.reduce((s, c) => s + chargeAmountForPeriod(c, periodStart, periodEnd), 0);
      let recoverableRate = recoverableRateFor(category.nature, category.recoverableRate);
      let excludedReason: string | undefined;
      if (residential && recoverableRate > 0 && isTaxeFonciereCategory(category.name)) {
        recoverableRate = 0;
        excludedReason = "Taxe foncière non récupérable sur un bail d'habitation (seule la TEOM l'est)";
        leaseWarnings.push(taxeFonciereHabitationWarning(category.name, tenantLabel));
      }
      // Répartition au centime entre TOUS les lots de l'immeuble (A95) : la
      // somme des parts des lots égale la charge récupérable ; la part d'un bail
      // est ensuite ramenée, sous-période par sous-période, à ses jours
      // d'occupation et aux lots alors loués (A90, lotSegments).
      const lotAmounts = distributeCents(
        totalAmount * recoverableRate,
        buildingLots.map((lot) => lotAllocationRate(category, lot, totals))
      );
      const lotAmountById = new Map(buildingLots.map((lot, i) => [lot.id, lotAmounts[i] ?? 0]));
      let occupiedAmount = 0;
      let allocatedAmount = 0;
      let tenantShare = 0;
      for (const seg of segments) {
        const amount = catCharges.reduce((s, c) => s + chargeAmountForPeriod(c, seg.start, seg.end), 0);
        occupiedAmount += amount;
        allocatedAmount += amount * seg.lots.reduce((s, lot) => s + lotAllocationRate(category, lot, totals), 0);
        for (const lot of seg.lots) {
          const part = totalAmount ? (lotAmountById.get(lot.id) ?? 0) * (amount / totalAmount) : 0;
          rawLots.set(lot.id, (rawLots.get(lot.id) ?? 0) + part);
        }
        const segLotsAmount = seg.lots.reduce((s, lot) => s + (lotAmountById.get(lot.id) ?? 0), 0);
        tenantShare += totalAmount !== 0 ? segLotsAmount * (amount / totalAmount) : 0;
      }
      // Taux affiché : moyenne pondérée par les charges des sous-périodes.
      const allocationRate = occupiedAmount > 0
        ? allocatedAmount / occupiedAmount
        : (segments[segments.length - 1]?.lots ?? leaseLots).reduce((s, lot) => s + lotAllocationRate(category, lot, totals), 0);
      totalTenantShare += tenantShare;

      const method = effectiveMethod(category, totals);
      if (method !== category.allocationMethod && recoverableRate > 0) {
        leaseWarnings.push(`${category.name} · clé ${allocationLabels[category.allocationMethod] ?? category.allocationMethod} indisponible. Vérifiez la répartition de remplacement (${allocationLabels[method]}) avant finalisation.`);
      }
      const sourceIds = catCharges.filter(c => c.id && chargeAmountForPeriod(c, periodStart, periodEnd) !== 0).map(c => c.id!);
      categories.push({
        ...(sourceIds.length ? { sourceIds } : {}),
        categoryName: category.name,
        nature: category.nature,
        totalAmount: roundMoney(totalAmount),
        recoverableAmount: roundMoney(totalAmount * recoverableRate),
        allocationMethod: method,
        allocationRate: Math.round(allocationRate * 10000) / 100,
        tenantShare: roundMoney(tenantShare),
        ...(excludedReason ? { excludedReason } : {}),
      });
    }

    const totalProvisions = roundMoney(lease.calledProvisions);
    const totalCharges = roundMoney(totalTenantShare);
    warnings.push(...leaseWarnings);
    results.push({
      leaseId: lease.id,
      lotCharges: lotChargesAtCents(rawLots, totalCharges),
      occupancyStart: occupancy.start,
      occupancyEnd: occupancy.end,
      prorataDays: occupancy.days,
      totalCharges,
      totalProvisions,
      // Convention : positif = complément dû par le locataire, négatif = trop-perçu à rembourser.
      balance: roundMoney(totalCharges - totalProvisions),
      shareRatio: totals.totalTantiemes > 0 ? Math.round((lotShares / totals.totalTantiemes) * 10000) / 10000 : 0,
      lotShares,
      totalShares: totals.totalTantiemes,
      categories,
      warnings: leaseWarnings,
    });
  }

  return { results, warnings };
}

// ─── Bail portant sur plusieurs immeubles (A12, 17/12/2026) ───────────────────

export type BuildingRegularizationShare = {
  buildingId: string;
  buildingName: string | null;
  /** Résultat du bail calculé sur cet immeuble (charges de l'immeuble seules). */
  result: LeaseRegularizationResult;
};

export type ConsolidatedLeaseRegularization = LeaseRegularizationResult & {
  /** Détail par immeuble, présent seulement si le bail porte sur plusieurs immeubles. */
  buildings: Array<{
    buildingId: string;
    buildingName: string | null;
    totalCharges: number;
    lotShares: number;
    totalShares: number;
    shareRatio: number;
    categories: RegularizationCategoryDetail[];
  }> | null;
};

/**
 * Régularisation consolidée d'un bail : la base n'en garde qu'une par bail et
 * par exercice (`@@unique([leaseId, fiscalYear])`), alors que le calcul se
 * fait immeuble par immeuble. Les charges de chaque immeuble s'additionnent ;
 * les provisions appelées (celles du bail, tous lots confondus) ne sont
 * déduites qu'une fois. Le premier élément est l'immeuble d'où la
 * régularisation est lancée ; les provisions sont lues sur lui.
 */
export function consolidateLeaseRegularization(shares: BuildingRegularizationShare[]): ConsolidatedLeaseRegularization {
  const [primary] = shares;
  if (!primary) throw new Error("consolidateLeaseRegularization : aucun immeuble");
  if (shares.length === 1) return { ...primary.result, buildings: null };

  const ordered = [...shares].sort((a, b) =>
    (a.buildingName ?? a.buildingId).localeCompare(b.buildingName ?? b.buildingId, "fr") || a.buildingId.localeCompare(b.buildingId)
  );
  const totalCharges = roundMoney(ordered.reduce((s, share) => s + share.result.totalCharges, 0));
  const totalProvisions = primary.result.totalProvisions;
  const label = (share: BuildingRegularizationShare) => share.buildingName ?? "autre immeuble";
  return {
    ...primary.result,
    lotCharges: ordered.flatMap((s) => s.result.lotCharges ?? []),
    totalCharges,
    totalProvisions,
    balance: roundMoney(totalCharges - totalProvisions),
    // Quote-part globale non significative sur plusieurs immeubles : voir `buildings`.
    shareRatio: 0,
    lotShares: ordered.reduce((s, share) => s + share.result.lotShares, 0),
    totalShares: ordered.reduce((s, share) => s + share.result.totalShares, 0),
    categories: ordered.flatMap((share) =>
      share.result.categories.map((category) => ({ ...category, categoryName: `${category.categoryName} — ${label(share)}` }))
    ),
    warnings: [...new Set(ordered.flatMap((share) => share.result.warnings))],
    buildings: ordered.map((share) => ({
      buildingId: share.buildingId,
      buildingName: share.buildingName,
      totalCharges: share.result.totalCharges,
      lotShares: share.result.lotShares,
      totalShares: share.result.totalShares,
      shareRatio: share.result.shareRatio,
      categories: share.result.categories,
    })),
  };
}

/**
 * Charges d'un décompte imputées à UN immeuble (R17, 17/12/2026) : part de
 * l'immeuble dans `details.buildings` pour un bail sur plusieurs immeubles
 * (A12), sinon le total du décompte sur l'immeuble de lancement
 * (`details.buildingId`), et à défaut sur l'immeuble du lot principal. Partagé
 * par le budget et le détail par locataire pour qu'ils affichent les mêmes
 * montants arrêtés.
 */
export function regularizationChargesForBuilding(
  reg: { totalCharges: number; details?: unknown },
  buildingId: string,
  mainBuildingId: string | null | undefined,
): number {
  const details = reg.details && typeof reg.details === "object" ? (reg.details as Record<string, unknown>) : null;
  const buildings = Array.isArray(details?.buildings) ? (details!.buildings as Array<Record<string, unknown>>) : null;
  if (buildings && buildings.length > 0) {
    const entry = buildings.find((b) => b.buildingId === buildingId);
    return entry && typeof entry.totalCharges === "number" ? roundMoney(entry.totalCharges) : 0;
  }
  // Décompte antérieur au détail par immeuble (avant A12) : il ne porte que
  // les charges de l'immeuble d'où il a été lancé (`details.buildingId`,
  // enregistré depuis le 14/12/2026) ; à défaut, l'immeuble du lot principal
  // (décision de l'utilisateur du 17/12/2026, « immeuble de lancement »).
  const launchBuildingId = typeof details?.buildingId === "string" && details.buildingId ? details.buildingId : null;
  return (launchBuildingId ?? mainBuildingId) === buildingId ? roundMoney(reg.totalCharges) : 0;
}

// ─── Provisions réellement appelées ───────────────────────────────────────────

export type CalledInvoiceLike = {
  periodStart: Date | null;
  periodEnd: Date | null;
  lines: Array<{ label: string; totalHT: number }>;
};

/**
 * Ligne de provision sur charges d'un appel de loyer (A94, 17/12/2026).
 *
 * Aucune ligne de facture ne porte de marqueur structuré (type de ligne,
 * provision d'origine) : la détection reconnaît donc toutes les formes
 * produites par les générateurs de l'application, quel que soit le libellé
 * de la provision (« Eau », « Charges locatives »…) :
 *  - appel normal et proratisé (`buildRentCallLines`, aperçu, génération
 *    unitaire et en masse, cron) : « <provision> — <période> » ou
 *    « <provision> - <période> » ;
 *  - facture de sortie (`buildExitInvoiceLines`) : « <provision> du
 *    01/01/2024 au 15/03/2024 (prorata 75/91 j.) » ;
 *  - relevé de gestion d'un mandataire : « Charges <lot> - <période> » ;
 *  - avoir d'annulation : mêmes libellés, éventuellement préfixés « Avoir : ».
 * Une ligne de régularisation (« Régularisation de charges 2024 — trop-perçu
 * de provisions ») n'est jamais une provision appelée, ni une ligne de loyer.
 */
export function isProvisionLine(label: string, provisionLabels: string[]): boolean {
  const trimmed = label.trim().replace(/^avoir\s*:\s*/i, "");
  const n = normalizeLabel(trimmed);
  if (n.startsWith("loyer") || n.startsWith("regularisation")) return false;
  for (const raw of provisionLabels) {
    const known = normalizeLabel(raw.trim());
    if (!known) continue;
    if (n === known) return true;
    if (!n.startsWith(known)) continue;
    const rest = n.slice(known.length);
    // Séparateur de période (« — », « – », « - »), période de sortie (« du … »)
    // ou mention entre parenthèses.
    if (/^\s*[—–-](\s|$)/.test(rest) || /^\s+du\s+\d/.test(rest) || /^\s*\(/.test(rest)) return true;
  }
  return n.includes("provision") || /^charges(\s|$)/.test(n);
}

/**
 * Filtre Prisma des factures dont les lignes de provision comptent comme
 * « provisions appelées » sur une période : appels de loyer émis (hors
 * brouillons et factures annulées) et avoirs qui les annulent. Partagé par
 * la régularisation, le détail par locataire et le budget des charges.
 */
export function annualCallsWhere(societyId:string,leaseId:string,year:number){
  const from=parisMonthStart(year,1),until=parisMonthStart(year+1,1);
  return {...calledProvisionInvoicesWhere(societyId,[leaseId],from,until),
    periodStart:{lt:until},periodEnd:{gte:from}};
}

export function calledProvisionInvoicesWhere(societyId: string, leaseIds: string[], periodStart: Date, periodEnd: Date) {
  return {
    societyId,
    leaseId: { in: leaseIds },
    status: { notIn: ["BROUILLON" as const, "ANNULEE" as const] },
    // Bornes élargies d'un jour (A584, 17/12/2026) : un appel du seul 31/12
    // enregistré à minuit UTC (31/12 01:00 à Paris) tombait après la borne
    // « 31/12 minuit Paris » (30/12 23:00 UTC) et sortait de l'exercice. Le
    // calcul au jour civil parisien (`sumCalledProvisions`) écarte ensuite ce
    // qui ne chevauche pas la période (appel du 01/01 suivant, par exemple).
    periodStart: { lte: addParisDays(periodEnd, 1) },
    periodEnd: { gte: addParisDays(periodStart, -1) },
    OR: [
      { invoiceType: "APPEL_LOYER" as const },
      { invoiceType: "AVOIR" as const, creditNoteFor: { invoiceType: "APPEL_LOYER" as const, status: { not: "ANNULEE" as const } } },
    ],
  };
}

/**
 * Provisions HT appelées par bail sur la période (même règle que la
 * régularisation : `calledProvisionInvoicesWhere` + `sumCalledProvisions`).
 * Chaque bail n'est compté que sur sa période d'occupation dans l'exercice
 * (A142) : un bail résilié dont la provision est restée active ne compte
 * rien après sa sortie, même si un appel a été émis à tort.
 */
export async function fetchCalledProvisionsByLease(
  societyId: string,
  leases: Array<{ id: string; provisionLabels: string[]; occupancy: { start: Date; end: Date } }>,
  periodStart: Date,
  periodEnd: Date
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (leases.length === 0) return result;
  const invoices = await prisma.invoice.findMany({
    where: calledProvisionInvoicesWhere(societyId, leases.map((l) => l.id), periodStart, periodEnd),
    select: { leaseId: true, periodStart: true, periodEnd: true, lines: { select: { label: true, totalHT: true } } },
  });
  for (const lease of leases) {
    result.set(
      lease.id,
      sumCalledProvisions(
        (invoices ?? []).filter((inv) => inv.leaseId === lease.id),
        lease.provisionLabels,
        lease.occupancy.start,
        lease.occupancy.end
      )
    );
  }
  return result;
}

/**
 * Répartit `total` (au centime) proportionnellement à `weights` (poids négatifs
 * comptés pour 0) ; poids tous nuls → proportionnellement à `fallback` (jours),
 * puis au dernier si `fallback` est nul aussi. Méthode des plus grands restes
 * (`distributeCents` sur des poids normalisés) : chaque part est l'arrondi le
 * plus proche possible et la somme des parts égale toujours `total`.
 */
export function allocateCents(total: number, weights: number[], fallback: number[]): number[] {
  if (weights.length === 0) return [];
  const positive = (list: number[]) => list.map((w) => (Number.isFinite(w) ? Math.max(0, w) : 0));
  const w = positive(weights);
  const base = w.some((x) => x > 0) ? w : positive(fallback);
  const sum = base.reduce((acc, x) => acc + x, 0);
  if (sum <= 0) return base.map((_, i) => (i === base.length - 1 ? roundMoney(total) : 0));
  return distributeCents(roundMoney(total), base.map((x) => x / sum));
}

/**
 * Part réglée (0..1) d'un appel de loyer, selon le lettrage existant des
 * paiements (décision de l'utilisateur du 17/12/2026, « deux colonnes ») :
 * montant recouvré (exigible net des avoirs émis − reste dû, règle unique
 * `invoiceNetDue` / `invoiceOutstanding`, base bailleur) rapporté à
 * l'exigible net. Base bailleur : pour un appel géré par un mandataire, le
 * montant attendu est le net reversé (`expectedNetAmount`) quand il est
 * renseigné, comme pour le passage de l'appel au statut payé — un relevé égal
 * au net règle l'appel en entier. Paiements comptés à la date du jour (pas de
 * date d'arrêté) : un règlement de 2027 sur un appel de 2026 est compté. Un paiement est affecté à l'appel qu'il règle et, s'il est
 * partiel, réparti au prorata des lignes de l'appel (loyer et provisions).
 * Exigible nul (appel entièrement crédité) → 0.
 */
export function invoicePaidRatio(invoice: OutstandingInvoice): number {
  const netDue = invoiceNetDue(invoice, { basis: "bailleur" });
  // Montant absent ou nul (données partielles) : rien n'est compté comme réglé.
  if (!Number.isFinite(netDue) || netDue <= 0) return 0;
  const ratio = (netDue - invoiceOutstanding(invoice, { basis: "bailleur" })) / netDue;
  return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
}

/**
 * Provisions appelées et réglées par bail ET par titulaire (décisions de
 * l'utilisateur du 17/12/2026, « provisions réelles » et « deux colonnes ») :
 * même lecture que `fetchCalledProvisionsByLease`, chaque appel ou avoir étant
 * rattaché au titulaire à qui il a été adressé (`Invoice.tenantId`), ou, s'il
 * n'est pas un titulaire de la période, au titulaire en vigueur au début de la
 * période facturée (`holderOf`). Sommes NON arrondies par titulaire (`rawByTenant`,
 * `paidRawByTenant`) : l'appelant répartit les totaux arrondis selon elles
 * (`allocateCents`), pour que la somme des titulaires égale le total.
 * Provisions réglées : part de chaque appel réglée (`invoicePaidRatio`) ; un
 * avoir reprend la part réglée de l'appel qu'il annule.
 */
export async function fetchCalledProvisionsByHolder(
  societyId: string,
  leases: Array<{
    id: string;
    provisionLabels: string[];
    occupancy: { start: Date; end: Date };
    holderOf: (invoice: { tenantId: string; periodStart: Date | null }) => string;
  }>,
  periodStart: Date,
  periodEnd: Date
): Promise<Map<string, { total: number; rawByTenant: Map<string, number>; paidTotal: number; paidRawByTenant: Map<string, number> }>> {
  const result = new Map<string, { total: number; rawByTenant: Map<string, number>; paidTotal: number; paidRawByTenant: Map<string, number> }>();
  if (leases.length === 0) return result;
  const invoices = await prisma.invoice.findMany({
    where: calledProvisionInvoicesWhere(societyId, leases.map((l) => l.id), periodStart, periodEnd),
    select: {
      id: true,
      leaseId: true,
      tenantId: true,
      invoiceType: true,
      creditNoteForId: true,
      periodStart: true,
      periodEnd: true,
      lines: { select: { label: true, totalHT: true } },
      totalTTC: true,
      isThirdPartyManaged: true,
      expectedNetAmount: true,
      payments: { select: { amount: true } },
      creditNotes: {
        where: { invoiceType: "AVOIR", status: { notIn: [...CREDIT_NOTE_NOT_EMITTED_STATUSES] } },
        select: { totalTTC: true, status: true, invoiceType: true },
      },
    },
  });
  const paidRatioById = new Map((invoices ?? []).filter((inv) => inv.invoiceType !== "AVOIR").map((inv) => [inv.id, invoicePaidRatio(inv)]));
  for (const lease of leases) {
    const own = (invoices ?? []).filter((inv) => inv.leaseId === lease.id);
    const rawByTenant = new Map<string, number>();
    const paidRawByTenant = new Map<string, number>();
    let total = 0;
    let paidTotal = 0;
    for (const inv of own) {
      const amount = calledProvisionOfInvoice(inv, lease.provisionLabels, lease.occupancy.start, lease.occupancy.end);
      if (amount === 0) continue;
      const ratio = inv.invoiceType === "AVOIR"
        ? (inv.creditNoteForId ? (paidRatioById.get(inv.creditNoteForId) ?? 0) : 0)
        : (paidRatioById.get(inv.id) ?? 0);
      const tenantId = lease.holderOf({ tenantId: inv.tenantId, periodStart: inv.periodStart });
      rawByTenant.set(tenantId, (rawByTenant.get(tenantId) ?? 0) + amount);
      paidRawByTenant.set(tenantId, (paidRawByTenant.get(tenantId) ?? 0) + amount * ratio);
      total += amount;
      paidTotal += amount * ratio;
    }
    result.set(lease.id, { total: roundMoney(total), rawByTenant, paidTotal: roundMoney(paidTotal), paidRawByTenant });
  }
  return result;
}

/** Provisions HT d'un appel ou avoir comptées sur la période (non arrondies). */
export function calledProvisionOfInvoice(
  invoice: CalledInvoiceLike,
  provisionLabels: string[],
  periodStart: Date,
  periodEnd: Date
): number {
  if (!invoice.periodStart || !invoice.periodEnd) return 0;
  const invoiceDays = inclusiveDays(invoice.periodStart, invoice.periodEnd);
  if (invoiceDays === 0) return 0;
  const ratio = overlapDays(invoice.periodStart, invoice.periodEnd, periodStart, periodEnd) / invoiceDays;
  if (ratio <= 0) return 0;
  const provisions = invoice.lines
    .filter((line) => isProvisionLine(line.label, provisionLabels))
    .reduce((s, line) => s + line.totalHT, 0);
  return provisions * ratio;
}

/**
 * Somme HT des provisions appelées sur la période (factures validées, avoirs
 * d'annulation inclus en négatif). Une facture dont la période déborde de
 * l'exercice n'est retenue qu'au prorata des jours communs.
 */
export function sumCalledProvisions(
  invoices: CalledInvoiceLike[],
  provisionLabels: string[],
  periodStart: Date,
  periodEnd: Date
): number {
  let total = 0;
  for (const invoice of invoices) total += calledProvisionOfInvoice(invoice, provisionLabels, periodStart, periodEnd);
  return roundMoney(total);
}

// ─── Régularisation : lecture en base et enregistrement ───────────────────────

/** Statuts de bail retenus : un bail en contentieux occupe toujours le lot. */
export const REGULARIZATION_LEASE_STATUSES = ["EN_COURS", "RESILIE", "RENOUVELE", "CONTENTIEUX"] as const;

/**
 * Périmètre des baux du budget et du détail par locataire (A583, 17/12/2026),
 * aligné sur la régularisation : baux non supprimés, de statut
 * `REGULARIZATION_LEASE_STATUSES` (contentieux compris), commencés avant la
 * fin de l'exercice. Un bail portant un décompte FINALISÉ de l'exercice reste
 * retenu quel que soit son statut actuel : le statut a pu changer depuis la
 * clôture, le décompte arrêté demeure.
 */
export function chargeScopeLeaseWhere(params: {
  societyId: string;
  fiscalYear: number;
  /** Borne exclue : début du jour parisien qui suit la fin de l'exercice. */
  startBefore: Date;
}) {
  return {
    societyId: params.societyId,
    deletedAt: null,
    startDate: { lt: params.startBefore },
    OR: [
      { status: { in: [...REGULARIZATION_LEASE_STATUSES] } },
      { chargeRegularizations: { some: { fiscalYear: params.fiscalYear, isFinalized: true } } },
    ],
  };
}

export type RunBuildingRegularizationResult =
  | { ok: true; created: number; totalBalance: number; warnings: string[] }
  | { ok: false; error: string };

export function regularizationChargesQuery(societyId: string, buildingId: string | { in: string[] }, periodStart: Date, periodEnd: Date, db: Prisma.TransactionClient = prisma) {
  return db.charge.findMany({
    where: {
      societyId,
      buildingId,
      // Bornes élargies d'un jour (instants stockés à minuit Paris ou UTC) :
      // le calcul en jours civils parisiens (`chargeAmountForPeriod`) écarte
      // ensuite ce qui tombe hors de l'exercice.
      periodStart: { lte: addParisDays(periodEnd, 1) },
      periodEnd: { gte: addParisDays(periodStart, -1) },
    },
    include: {
      category: {
        include: {
          allocationKeys: {
            include: { entries: { select: { lotId: true, percentage: true } } },
          },
        },
      },
    },
  });
}

export type RegularizationChargeRow = Awaited<ReturnType<typeof regularizationChargesQuery>>[number];

/** Catégories récupérables à clé explicite (compteur, personnalisée) sans clé saisie. */
export function categoriesMissingKey(charges: RegularizationChargeRow[]): string[] {
  return [
    ...new Set(
      charges
        .filter((charge) => {
          const method = charge.category.allocationMethod;
          const keys = charge.category.allocationKeys ?? [];
          return charge.category.nature !== "PROPRIETAIRE" && (method === "COMPTEUR" || method === "PERSONNALISE") && keys.length === 0;
        })
        .map((charge) => charge.category.name)
    ),
  ];
}

/**
 * Charge les données d'un immeuble, calcule (`computeBuildingRegularization`)
 * et enregistre une `ChargeRegularization` par bail occupant sur la période.
 * Implémentation unique appelée par les deux actions serveur.
 *
 * Bail portant aussi sur des lots d'autres immeubles (A12, 17/12/2026) : ses
 * charges sont calculées sur chacun de ses immeubles et additionnées, et ses
 * provisions appelées ne sont déduites qu'une fois
 * (`consolidateLeaseRegularization`). Lancée depuis n'importe lequel de ses
 * immeubles, la régularisation du bail est la même ; le détail par immeuble
 * est conservé dans `details.buildings`.
 */
export async function runBuildingRegularization(params: {
  onlyReviewed?: boolean;
  societyId: string;
  buildingId: string;
  fiscalYear: number;
  periodStart: Date;
  periodEnd: Date;
}): Promise<RunBuildingRegularizationResult> {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charge-reports:" + params.societyId}))`;
    return calculateLocked(tx, params);
  }, { isolationLevel: "ReadCommitted", timeout: 30000 });
}

async function calculateLocked(tx: Prisma.TransactionClient, params: Parameters<typeof runBuildingRegularization>[0]): Promise<RunBuildingRegularizationResult> {
  const { societyId, buildingId, fiscalYear, periodStart, periodEnd } = params;

  if (!matchesReviewYear(fiscalYear,periodStart,periodEnd))
    return {ok:false,error:"Les dates doivent appartenir à l’exercice sélectionné."};
  const charges = await regularizationChargesQuery(societyId, buildingId, periodStart, periodEnd, tx);

  if (charges.length === 0) {
    return { ok: false, error: "Aucune charge trouvée pour cet immeuble sur cette période" };
  }

  const categoriesWithoutExplicitKey = categoriesMissingKey(charges);
  if (categoriesWithoutExplicitKey.length > 0) {
    return { ok: false, error: `Clé de répartition requise pour : ${categoriesWithoutExplicitKey.join(", ")}` };
  }

  // Tous les lots de l'immeuble, vacants compris (dénominateur de la répartition).
  const buildingLots = await tx.lot.findMany({
    where: { buildingId, building: { societyId } },
    select: { id: true, area: true, commonShares: true, number: true },
  });
  const buildingLotIds = buildingLots.map((l) => l.id);

  const leases = await tx.lease.findMany({
    where: {
      societyId,
      deletedAt: null,
      status: { in: [...REGULARIZATION_LEASE_STATUSES] },
      startDate: { lte: periodEnd },
      OR: [
        { lotId: { in: buildingLotIds } },
        { leaseLots: { some: { lotId: { in: buildingLotIds } } } },
      ],
    },
    select: {
      id: true,
      leaseType: true,
      status: true,
      startDate: true,
      entryDate: true,
      endDate: true,
      exitDate: true,
      lotId: true,
      lot: { select: { number: true, buildingId: true } },
      leaseLots: { select: { lotId: true, lot: { select: { buildingId: true } } } },
      tenantId: true,
      tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
      chargeYearReviews: { where: { fiscalYear }, select: { status: true, calledCents:true, version:true } },
      chargeRegularizations: { where: { fiscalYear, societyId }, select: { details: true } },
      chargeProvisions: { select: { label: true } },
      // Historiques (A89, A90) : titulaires de la période et lots en vigueur.
      tenantHistories: {
        orderBy: { startDate: "asc" as const },
        select: {
          tenantId: true,
          startDate: true,
          endDate: true,
          tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
        },
      },
      amendments: lotAmendmentsSelect,
    },
  });

  const occupying = leases.filter((l) => leaseOccupancyInPeriod(l, periodStart, periodEnd) !== null);
  if (occupying.length === 0) {
    return { ok: false, error: "Aucun bail actif sur cet immeuble pour cette période" };
  }

  // Provisions réellement appelées : appels de loyer émis (hors brouillons et
  // factures annulées) et avoirs qui les annulent.
  const invoices = await tx.invoice.findMany({
    where: calledProvisionInvoicesWhere(societyId, occupying.map((l) => l.id), periodStart, periodEnd),
    select: {
      leaseId: true,
      periodStart: true,
      periodEnd: true,
      lines: { select: { label: true, totalHT: true } },
    },
  });

  const tenantNameOf = (lease: (typeof occupying)[number]) =>
    lease.tenant.entityType === "PERSONNE_MORALE"
      ? (lease.tenant.companyName ?? "Locataire")
      : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim();

  const lotIdsOf = (lease: (typeof occupying)[number]) => [lease.lotId, ...(lease.leaseLots ?? []).map((ll) => ll.lotId)];
  const lotSegmentsOf = (lease: (typeof occupying)[number]) =>
    lotSegmentsForPeriod(
      { lotId: lease.lotId, leaseLots: lease.leaseLots, lotAmendments: lease.amendments },
      periodStart,
      periodEnd,
    );
  // Titulaires de la période régularisée (A89), au prorata de leurs jours
  // d'occupation : ce sont eux, et non le titulaire actuel, qui reçoivent le
  // trop-perçu ou doivent le complément.
  const holdersOf = (lease: (typeof occupying)[number], start: Date, end: Date) =>
    holdersForPeriod(lease, start, end).map((h) => {
      const t = (lease.tenantHistories ?? []).find((row) => row.tenantId === h.tenantId)?.tenant
        ?? (h.tenantId === lease.tenantId ? lease.tenant : null);
      const name = t
        ? (t.entityType === "PERSONNE_MORALE" ? (t.companyName ?? "Locataire") : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim())
        : "Locataire";
      return { tenantId: h.tenantId, tenantName: name || "Locataire", start: dateOnlyIso(h.start), end: dateOnlyIso(h.end), days: h.days };
    });
  const toRegularizationLease = (lease: (typeof occupying)[number], calledProvisions: number): RegularizationLease => ({
    id: lease.id,
    leaseType: lease.leaseType,
    status: lease.status,
    startDate: lease.startDate,
    entryDate: lease.entryDate,
    endDate: lease.endDate,
    exitDate: lease.exitDate,
    lotIds: lotIdsOf(lease),
    lotSegments: lotSegmentsOf(lease),
    calledProvisions,
    tenantLabel: tenantNameOf(lease) || "le locataire",
  });

  const { results, warnings } = computeBuildingRegularization({
    periodStart,
    periodEnd,
    charges,
    buildingLots,
    leases: occupying.map((lease) =>
      toRegularizationLease(
        lease,
        lease.chargeYearReviews?.[0]?.status==="IMPORTED" ? (lease.chargeYearReviews[0].calledCents ?? 0)/100 : sumCalledProvisions(
          (invoices ?? []).filter((inv) => inv.leaseId === lease.id),
          (lease.chargeProvisions ?? []).map((p) => p.label),
          leaseOccupancyInPeriod(lease,periodStart,periodEnd)!.start,
          leaseOccupancyInPeriod(lease,periodStart,periodEnd)!.end
        )
      )
    ),
  });

  // ── Autres immeubles des baux multi-immeubles (A12) ──
  const otherBuildingsOf = new Map<string, Set<string>>();
  for (const lease of occupying) {
    const ids = new Set(
      [lease.lot?.buildingId, ...(lease.leaseLots ?? []).map((ll) => ll.lot?.buildingId)].filter(
        (id): id is string => typeof id === "string" && id.length > 0 && id !== buildingId
      )
    );
    if (ids.size > 0) otherBuildingsOf.set(lease.id, ids);
  }
  const otherBuildingIds = [...new Set([...otherBuildingsOf.values()].flatMap((ids) => [...ids]))];
  const buildingNames = new Map<string, string | null>();
  const otherResults = new Map<string, BuildingRegularizationShare[]>();
  if (otherBuildingIds.length > 0) {
    const [otherCharges, otherLots, buildings] = await Promise.all([
      regularizationChargesQuery(societyId, { in: otherBuildingIds }, periodStart, periodEnd, tx),
      tx.lot.findMany({
        where: { buildingId: { in: otherBuildingIds }, building: { societyId } },
        select: { id: true, area: true, commonShares: true, number: true, buildingId: true },
      }),
      tx.building.findMany({
        where: { id: { in: [buildingId, ...otherBuildingIds] }, societyId },
        select: { id: true, name: true },
      }),
    ]);
    for (const b of buildings ?? []) buildingNames.set(b.id, b.name);

    const otherMissingKey = categoriesMissingKey(otherCharges);
    if (otherMissingKey.length > 0) {
      return {
        ok: false,
        error: `Clé de répartition requise pour : ${otherMissingKey.join(", ")} (autre immeuble d'un bail régularisé ici)`,
      };
    }

    for (const otherId of otherBuildingIds) {
      const leasesHere = occupying.filter((lease) => otherBuildingsOf.get(lease.id)?.has(otherId));
      const { results: here } = computeBuildingRegularization({
        periodStart,
        periodEnd,
        charges: otherCharges.filter((c) => c.buildingId === otherId),
        buildingLots: otherLots.filter((l) => l.buildingId === otherId),
        // Provisions déduites une seule fois, sur l'immeuble de lancement.
        leases: leasesHere.map((lease) => toRegularizationLease(lease, 0)),
      });
      for (const result of here) {
        const list = otherResults.get(result.leaseId) ?? [];
        list.push({ buildingId: otherId, buildingName: buildingNames.get(otherId) ?? null, result });
        otherResults.set(result.leaseId, list);
      }
    }
  }

  const leaseById = new Map(occupying.map((l) => [l.id, l]));
  const finalized = await tx.chargeRegularization.findMany({
    where: { societyId, fiscalYear, leaseId: { in: results.map((r) => r.leaseId) }, isFinalized: true },
    select: { leaseId: true },
  });
  const protectedLeases = new Set(finalized.map((r) => r.leaseId));
  let created = 0;
  let totalBalance = 0;
  for (const buildingResult of results) {
    const source = leaseById.get(buildingResult.leaseId);
    const review = source?.chargeYearReviews?.[0];
    if (params.onlyReviewed && !review) {
      warnings.push("Contrôle à renseigner pour " + tenantNameOf(source!));
      continue;
    }
    if (review?.status==="IMPORTED" && (review.calledCents===null || (invoices??[]).some(i=>i.leaseId===source!.id && i.periodStart && i.periodEnd && overlapDays(i.periodStart,i.periodEnd,periodStart,periodEnd)>0)
        || new Set(holdersOf(source!,buildingResult.occupancyStart,buildingResult.occupancyEnd).map(h=>h.tenantId)).size>1
        || dateOnlyIso(periodStart)!==fiscalYear+"-01-01" || dateOnlyIso(periodEnd)!==fiscalYear+"-12-31")) {
      warnings.push("Provisions externes de " + tenantNameOf(source!) + " · exercice entier, titulaire unique et absence d’appel interne requis.");
      continue;
    }
    if (reviewBlocked(source?.chargeYearReviews?.[0]) || source?.chargeRegularizations?.some(r => isManualReview(r.details))) {
      warnings.push("Calcul ignoré pour " + tenantNameOf(source!) + " · contrôle annuel ou décompte historique protégé.");
      continue;
    }
    if (protectedLeases.has(buildingResult.leaseId)) {
      warnings.push("Décompte déjà finalisé et conservé pour " + tenantNameOf(leaseById.get(buildingResult.leaseId)!) + ".");
      continue;
    }
    const result = consolidateLeaseRegularization([
      { buildingId, buildingName: buildingNames.get(buildingId) ?? null, result: buildingResult },
      ...(otherResults.get(buildingResult.leaseId) ?? []),
    ]);
    for (const warning of result.warnings) if (!warnings.includes(warning)) warnings.push(warning);
    created++;
    const lease = leaseById.get(result.leaseId)!;
    totalBalance += result.balance;
    // Titulaire(s) de la période régularisée (A89), pas le titulaire actuel :
    // mention et liste enregistrées seulement si le bail a changé de titulaire.
    const holders = holdersOf(lease, result.occupancyStart, result.occupancyEnd);
    const holderChanged = holders.length > 1 || (holders[0] !== undefined && holders[0].tenantId !== lease.tenantId);
    const periodHolderNames = [...new Set(holders.map((h) => h.tenantName))];
    const details = {
      tenantName: holderChanged ? periodHolderNames.join(" puis ") : tenantNameOf(lease),
      ...(holderChanged
        ? { holders, periodHolderLabel: `Titulaire de la période : ${periodHolderNames.join(", ")}` }
        : {}),
      lotNumber: lease.lot?.number ?? null,
      buildingId,
      prorataDays: result.prorataDays,
      occupancyStart: dateOnlyIso(result.occupancyStart),
      occupancyEnd: dateOnlyIso(result.occupancyEnd),
      monthsCovered: inclusiveMonths(result.occupancyStart, result.occupancyEnd),
      shareRatio: result.shareRatio,
      lotShares: result.lotShares,
      lotCharges: result.lotCharges ?? [],
      totalShares: result.totalShares,
      provisionsSource: review?.status==="IMPORTED" ? "EXTERNES_HT" : "APPELS_VALIDES",
      ...(review ? {reviewVersion:review.version} : {}),
      categories: result.categories,
      totalRecoverableAllocated: result.totalCharges,
      ...(result.buildings ? { buildings: result.buildings } : {}),
      ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    };
    const data = {
      societyId,
      periodStart,
      periodEnd,
      totalCharges: result.totalCharges,
      totalProvisions: result.totalProvisions,
      balance: result.balance,
      details,
      isFinalized: false,
    };
    await tx.chargeRegularization.upsert({
      // En cas de finalisation concurrente, la clé unique empêche aussi une recréation.
      where: { leaseId_fiscalYear: { leaseId: result.leaseId, fiscalYear }, societyId, isFinalized: false },
      update: data,
      create: { ...data, leaseId: result.leaseId, fiscalYear },
    });
  }

  return { ok: true, created, totalBalance: roundMoney(totalBalance), warnings };
}
