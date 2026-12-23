"use server";

import { savedLotCharges } from "@/lib/charge-lots";
import { prisma } from "@/lib/prisma";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { calendarYearDateRange, parisMidnight } from "@/lib/accounting-dates";
import {
  categoriesMissingKey,
  chargeAmountForPeriod,
  chargeScopeLeaseWhere,
  computeBuildingRegularization,
  fetchCalledProvisionsByLease,
  leaseOccupancyInPeriod,
  recoverableRateFor,
  regularizationChargesForBuilding,
  regularizationChargesQuery,
  roundMoney,
} from "@/actions/charge-shared";
import { lotAmendmentsSelect, lotSegmentsForPeriod } from "@/lib/lease-state-at";

export type BuildingBudgetRow = {
  lots: { id: string; number: string; amount: number; leaseIds: string[] }[];
  unallocated: number;
  buildingId: string;
  buildingName: string;
  buildingCity: string;
  totalProvisions: number;
  /**
   * Charges récupérables imputables aux locataires (A585, 17/12/2026) : même
   * calcul que la régularisation (`computeBuildingRegularization`), lot par
   * lot et bail par bail — taxe foncière exclue des baux d'habitation, part
   * des lots vacants laissée au bailleur.
   */
  actualCharges: number;
  /** Part théorique : charges × taux récupérable de la catégorie, tous lots confondus. */
  theoreticalCharges: number;
  balance: number;
  /** Avertissements du calcul (exclusions, clés de répartition). */
  warnings: string[];
};

export type ChargeBudgetSummaryData = {
  year: number;
  buildings: BuildingBudgetRow[];
  totals: { totalProvisions: number; actualCharges: number; theoreticalCharges: number; balance: number };
};

/**
 * Budget des charges par immeuble (A98, A142, A583 à A585 — 17/12/2026) :
 *  - provisions APPELÉES, et non échéances contractuelles : montants du
 *    décompte finalisé du bail pour l'année s'il existe, sinon lignes de
 *    provision des appels émis (même règle que la régularisation) ;
 *  - chaque bail n'est compté que sur sa période d'occupation effective
 *    (entrée, sortie ou résiliation, fin) : un bail résilié dont la provision
 *    est restée active ne compte plus rien après sa sortie ;
 *  - mêmes baux que la régularisation (`chargeScopeLeaseWhere` : contentieux
 *    compris, décompte finalisé conservé quel que soit le statut actuel) ;
 *  - charges récupérables calculées comme la régularisation (A585), la part
 *    théorique de la catégorie restant affichée à part ;
 *  - bornes et prorata en jours civils Europe/Paris.
 */
export async function getChargeBudgetSummary(
  societyId: string,
  year: number,
  buildingId?: string
): Promise<ActionResult<ChargeBudgetSummaryData>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" });

    const range = calendarYearDateRange(year);
    const yearStart = parisMidnight(year, 1, 1);
    const yearEnd = parisMidnight(year, 12, 31);

    const buildings = await prisma.building.findMany({
      where: { societyId, ...(buildingId ? { id: buildingId } : {}) },
      select: { id: true, name: true, city: true },
      orderBy: { name: "asc" },
    });

    if (buildings.length === 0) {
      return {
        success: true,
        data: { year, buildings: [], totals: { totalProvisions: 0, actualCharges: 0, theoreticalCharges: 0, balance: 0 } },
      };
    }

    const buildingIds = buildings.map((b) => b.id);

    const [charges, lots, leases, regularizations] = await Promise.all([
      // Même lecture que la régularisation (bornes élargies d'un jour, catégorie et clés).
      regularizationChargesQuery(societyId, { in: buildingIds }, yearStart, yearEnd),
      // Tous les lots des immeubles, vacants compris (dénominateur de la répartition).
      prisma.lot.findMany({
        where: { buildingId: { in: buildingIds }, building: { societyId } },
        select: { id: true, area: true, commonShares: true, number: true, buildingId: true },
      }),
      prisma.lease.findMany({
        where: {
          ...chargeScopeLeaseWhere({ societyId, fiscalYear: year, startBefore: range.lt }),
          AND: [
            {
              OR: [
                { lot: { buildingId: { in: buildingIds } } },
                { leaseLots: { some: { lot: { buildingId: { in: buildingIds } } } } },
              ],
            },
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
          tenant: { select: { entityType: true, firstName: true, lastName: true, companyName: true } },
          lot: { select: { building: { select: { id: true } } } },
          leaseLots: { select: { lotId: true } },
          amendments: lotAmendmentsSelect,
          chargeProvisions: { select: { label: true } },
        },
      }),
      prisma.chargeRegularization.findMany({
        where: { societyId, fiscalYear: year, isFinalized: true },
        select: { leaseId: true, totalProvisions: true, totalCharges: true, details: true },
      }),
    ]);

    const finalizedByLease = new Map((regularizations ?? []).map((r) => [r.leaseId, r]));
    const finalizedProvisions = new Map((regularizations ?? []).map((r) => [r.leaseId, r.totalProvisions]));
    const occupying = (leases ?? [])
      .map((lease) => ({ lease, occupancy: leaseOccupancyInPeriod(lease, yearStart, yearEnd) }))
      .filter((item) => item.occupancy !== null || finalizedProvisions.has(item.lease.id));
    // Provisions : comptées une fois, sur l'immeuble du lot principal du bail.
    const called = await fetchCalledProvisionsByLease(
      societyId,
      occupying
        .filter(({ lease, occupancy }) => occupancy !== null && !finalizedProvisions.has(lease.id))
        .map(({ lease, occupancy }) => ({
          id: lease.id,
          provisionLabels: (lease.chargeProvisions ?? []).map((p) => p.label),
          occupancy: occupancy!,
        })),
      yearStart,
      yearEnd
    );
    const provisionsOf = (leaseId: string) => finalizedProvisions.get(leaseId) ?? called.get(leaseId) ?? 0;

    const lotIdsOf = (lease: (typeof occupying)[number]["lease"]) => [lease.lotId, ...(lease.leaseLots ?? []).map((ll) => ll.lotId)];
    const tenantLabelOf = (lease: (typeof occupying)[number]["lease"]) => {
      const t = lease.tenant;
      if (!t) return "le locataire";
      const name = t.entityType === "PERSONNE_MORALE" ? (t.companyName ?? "") : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim();
      return name || "le locataire";
    };

    const rows: BuildingBudgetRow[] = buildings.map((b) => {
      const buildingCharges = (charges ?? []).filter((c) => c.buildingId === b.id);
      const theoreticalCharges = Math.round(
        buildingCharges.reduce((s, c) => {
          const amount = chargeAmountForPeriod(c, yearStart, yearEnd);
          return s + amount * recoverableRateFor(c.category.nature, c.category.recoverableRate);
        }, 0) * 100
      ) / 100;

      // Part imputable : calcul de la régularisation sur les baux occupant un
      // lot de l'immeuble (provisions sans objet ici).
      //  - Catégorie à clé explicite (compteur, personnalisée) sans clé : la
      //    régularisation refuse le calcul ; le budget ne l'impute à personne
      //    (sinon `lotAllocationRate` la répartirait aux tantièmes) et le signale.
      //  - Bail portant un décompte FINALISÉ : charges du décompte (montants
      //    arrêtés), comme le détail par locataire, et non un recalcul.
      const buildingLots = (lots ?? []).filter((l) => l.buildingId === b.id);
      const buildingLotIds = new Set(buildingLots.map((l) => l.id));
      const missingKey = categoriesMissingKey(buildingCharges);
      const missingKeyNames = new Set(missingKey);
      const imputableCharges = buildingCharges.filter((c) => !missingKeyNames.has(c.category.name));
      const inBuilding = occupying.filter(({ lease }) =>
        lotIdsOf(lease).some((id) => buildingLotIds.has(id)) || lease.lot.building.id === b.id
      );
      const finalizedCharges = inBuilding
        .filter(({ lease }) => finalizedByLease.has(lease.id))
        .reduce((sum, { lease }) => sum + regularizationChargesForBuilding(finalizedByLease.get(lease.id)!, b.id, lease.lot.building.id), 0);
      const { results, warnings } = computeBuildingRegularization({
        periodStart: yearStart,
        periodEnd: yearEnd,
        charges: imputableCharges,
        buildingLots,
        leases: inBuilding
          .filter(({ lease, occupancy }) => occupancy !== null && !finalizedByLease.has(lease.id) && lotIdsOf(lease).some((id) => buildingLotIds.has(id)))
          .map(({ lease }) => ({
            id: lease.id,
            leaseType: lease.leaseType,
            status: lease.status,
            startDate: lease.startDate,
            entryDate: lease.entryDate,
            endDate: lease.endDate,
            exitDate: lease.exitDate,
            lotIds: lotIdsOf(lease),
            lotSegments: lotSegmentsForPeriod(
              { lotId: lease.lotId, leaseLots: lease.leaseLots, lotAmendments: lease.amendments },
              yearStart,
              yearEnd,
            ),
            calledProvisions: 0,
            tenantLabel: tenantLabelOf(lease),
          })),
      });
      const actualCharges = roundMoney(results.reduce((s, r) => s + r.totalCharges, 0) + finalizedCharges);
      const rowWarnings = [
        ...(missingKey.length > 0
          ? [`Clé de répartition requise pour : ${missingKey.join(", ")} — ces charges ne sont imputées à aucun locataire tant que la clé n'est pas saisie (la régularisation de l'immeuble est refusée dans ce cas).`]
          : []),
        ...new Set(warnings),
      ];

      const totalProvisions = Math.round(
        occupying
          .filter(({ lease }) => lease.lot.building.id === b.id)
          .reduce((sum, { lease }) => sum + provisionsOf(lease.id), 0) * 100
      ) / 100;

      const byLot = new Map(buildingLots.map(lot => [lot.id, {
        id: lot.id, number: lot.number, amount: 0, leaseIds: [] as string[],
      }]));
      const live = new Map(results.map(r => [r.leaseId, r.lotCharges]));
      for (const { lease } of inBuilding) {
        const parts = live.get(lease.id) ?? savedLotCharges(finalizedByLease.get(lease.id)?.details);
        for (const part of parts) {
          const row = byLot.get(part.lotId);
          if (!row) continue;
          row.amount = roundMoney(row.amount + part.amount);
          row.leaseIds.push(lease.id);
        }
      }
      const lotsForDisplay = [...byLot.values()].sort((a, b) =>
        String(a.number).localeCompare(String(b.number), "fr", { numeric: true }));
      return {
        lots: lotsForDisplay,
        unallocated: roundMoney(actualCharges - lotsForDisplay.reduce((s, l) => s + l.amount, 0)),
        buildingId: b.id,
        buildingName: b.name,
        buildingCity: b.city ?? "",
        totalProvisions,
        actualCharges,
        theoreticalCharges,
        balance: Math.round((totalProvisions - actualCharges) * 100) / 100,
        warnings: rowWarnings,
      };
    });

    const totals = {
      totalProvisions: Math.round(rows.reduce((s, r) => s + r.totalProvisions, 0) * 100) / 100,
      actualCharges: Math.round(rows.reduce((s, r) => s + r.actualCharges, 0) * 100) / 100,
      theoreticalCharges: Math.round(rows.reduce((s, r) => s + r.theoreticalCharges, 0) * 100) / 100,
      balance: Math.round(rows.reduce((s, r) => s + r.balance, 0) * 100) / 100,
    };

    return { success: true, data: { year, buildings: rows, totals } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getChargeBudgetSummary]", error);
    return { success: false, error: "Erreur lors du calcul du budget" };
  }
}
