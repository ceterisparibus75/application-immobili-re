"use server";

import { prisma } from "@/lib/prisma";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { calendarYearDateRange, parisMidnight } from "@/lib/accounting-dates";
import {
  chargeAmountForPeriod,
  fetchCalledProvisionsByLease,
  leaseOccupancyInPeriod,
  recoverableRateFor,
} from "@/actions/charge-shared";

export type BuildingBudgetRow = {
  buildingId: string;
  buildingName: string;
  buildingCity: string;
  totalProvisions: number;
  actualCharges: number;
  balance: number;
};

export type ChargeBudgetSummaryData = {
  year: number;
  buildings: BuildingBudgetRow[];
  totals: { totalProvisions: number; actualCharges: number; balance: number };
};

/**
 * Budget des charges par immeuble (A98, A142 — 17/12/2026) :
 *  - provisions APPELÉES, et non échéances contractuelles : montants du
 *    décompte finalisé du bail pour l'année s'il existe, sinon lignes de
 *    provision des appels émis (même règle que la régularisation) ;
 *  - chaque bail n'est compté que sur sa période d'occupation effective
 *    (entrée, sortie ou résiliation, fin) : un bail résilié dont la provision
 *    est restée active ne compte plus rien après sa sortie ;
 *  - bornes et prorata en jours civils Europe/Paris.
 */
export async function getChargeBudgetSummary(
  societyId: string,
  year: number,
  buildingId?: string
): Promise<ActionResult<ChargeBudgetSummaryData>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const range = calendarYearDateRange(year);
    const yearStart = parisMidnight(year, 1, 1);
    const yearEnd = parisMidnight(year, 12, 31);

    const buildings = await prisma.building.findMany({
      where: { societyId, ...(buildingId ? { id: buildingId } : {}) },
      select: { id: true, name: true, city: true },
      orderBy: { name: "asc" },
    });

    if (buildings.length === 0) {
      return { success: true, data: { year, buildings: [], totals: { totalProvisions: 0, actualCharges: 0, balance: 0 } } };
    }

    const buildingIds = buildings.map((b) => b.id);

    const [charges, leases, regularizations] = await Promise.all([
      prisma.charge.findMany({
        where: {
          societyId,
          buildingId: { in: buildingIds },
          periodStart: { lt: range.lt },
          periodEnd: { gte: range.gte },
        },
        select: {
          buildingId: true,
          amount: true,
          date: true,
          periodStart: true,
          periodEnd: true,
          category: { select: { nature: true, recoverableRate: true } },
        },
      }),
      prisma.lease.findMany({
        where: {
          societyId,
          lot: { buildingId: { in: buildingIds } },
          startDate: { lt: range.lt },
          status: { in: ["EN_COURS", "RESILIE", "RENOUVELE"] },
        },
        select: {
          id: true,
          status: true,
          startDate: true,
          entryDate: true,
          endDate: true,
          exitDate: true,
          lot: { select: { building: { select: { id: true } } } },
          chargeProvisions: { select: { label: true } },
        },
      }),
      prisma.chargeRegularization.findMany({
        where: { societyId, fiscalYear: year, isFinalized: true },
        select: { leaseId: true, totalProvisions: true },
      }),
    ]);

    const finalizedProvisions = new Map((regularizations ?? []).map((r) => [r.leaseId, r.totalProvisions]));
    const occupying = (leases ?? [])
      .map((lease) => ({ lease, occupancy: leaseOccupancyInPeriod(lease, yearStart, yearEnd) }))
      .filter((item) => item.occupancy !== null || finalizedProvisions.has(item.lease.id));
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

    const rows: BuildingBudgetRow[] = buildings.map((b) => {
      const buildingCharges = charges.filter((c) => c.buildingId === b.id);
      const actualCharges = Math.round(
        buildingCharges.reduce((s, c) => {
          const amount = chargeAmountForPeriod(c, yearStart, yearEnd);
          return s + amount * recoverableRateFor(c.category.nature, c.category.recoverableRate);
        }, 0) * 100
      ) / 100;

      const totalProvisions = Math.round(
        occupying
          .filter(({ lease }) => lease.lot.building.id === b.id)
          .reduce((sum, { lease }) => sum + provisionsOf(lease.id), 0) * 100
      ) / 100;

      return {
        buildingId: b.id,
        buildingName: b.name,
        buildingCity: b.city ?? "",
        totalProvisions,
        actualCharges,
        balance: Math.round((totalProvisions - actualCharges) * 100) / 100,
      };
    });

    const totals = {
      totalProvisions: Math.round(rows.reduce((s, r) => s + r.totalProvisions, 0) * 100) / 100,
      actualCharges: Math.round(rows.reduce((s, r) => s + r.actualCharges, 0) * 100) / 100,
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
