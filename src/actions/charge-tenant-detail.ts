"use server";

import { prisma } from "@/lib/prisma";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { calendarYearDateRange, parisMidnight } from "@/lib/accounting-dates";
import { fetchCalledProvisionsByLease, leaseOccupancyInPeriod, roundMoney } from "@/actions/charge-shared";

export type TenantChargeRow = {
  leaseId: string;
  tenantName: string;
  lotNumber: string;
  /** Provisions appelées (décompte finalisé, sinon lignes des appels émis). */
  totalProvisions: number;
  totalChargesAllocated: number;
  balance: number;
  hasRegularization: boolean;
  regularizationIsFinalized: boolean;
};

/**
 * Détail des charges par locataire d'un immeuble pour une année civile
 * (A98, A143 — 17/12/2026) :
 *  - décompte FINALISÉ : provisions, charges et solde viennent tous du
 *    décompte (montants réellement arrêtés), jamais des paramètres du bail ;
 *  - sinon : provisions réellement appelées (lignes de provision des appels
 *    émis et avoirs, même règle que la régularisation), sur la seule période
 *    d'occupation du bail (A142) ; charges du décompte provisoire s'il existe,
 *    solde recalculé sur ces provisions.
 * Bornes en jours civils Europe/Paris (`calendarYearDateRange`).
 */
export async function getTenantChargeDetail(
  societyId: string,
  buildingId: string,
  year: number
): Promise<ActionResult<TenantChargeRow[]>> {
  try {
    await requireSocietyActionContext(societyId, "LECTURE");

    const range = calendarYearDateRange(year);
    const periodStart = parisMidnight(year, 1, 1);
    const periodEnd = parisMidnight(year, 12, 31);

    const [leases, regularizations] = await Promise.all([
      prisma.lease.findMany({
        where: {
          societyId,
          lot: { buildingId },
          startDate: { lt: range.lt },
          status: { in: ["EN_COURS", "RESILIE", "RENOUVELE"] },
        },
        select: {
          id: true,
          tenantId: true,
          status: true,
          startDate: true,
          entryDate: true,
          endDate: true,
          exitDate: true,
          tenant: {
            select: { id: true, entityType: true, firstName: true, lastName: true, companyName: true },
          },
          lot: { select: { number: true } },
          chargeProvisions: { select: { label: true } },
        },
        orderBy: { lot: { number: "asc" } },
      }),
      prisma.chargeRegularization.findMany({
        where: { societyId, fiscalYear: year },
        select: {
          leaseId: true,
          fiscalYear: true,
          totalCharges: true,
          totalProvisions: true,
          balance: true,
          isFinalized: true,
        },
      }),
    ]);

    const regByLease = new Map(regularizations.map((r) => [r.leaseId, r]));

    // Baux occupant l'immeuble pendant l'année, ou portant un décompte de l'année.
    const visible = leases
      .map((lease) => ({ lease, occupancy: leaseOccupancyInPeriod(lease, periodStart, periodEnd) }))
      .filter(({ lease, occupancy }) => occupancy !== null || regByLease.has(lease.id));

    const called = await fetchCalledProvisionsByLease(
      societyId,
      visible
        .filter(({ lease, occupancy }) => occupancy !== null && !regByLease.get(lease.id)?.isFinalized)
        .map(({ lease, occupancy }) => ({
          id: lease.id,
          provisionLabels: (lease.chargeProvisions ?? []).map((p) => p.label),
          occupancy: occupancy!,
        })),
      periodStart,
      periodEnd
    );

    const rows: TenantChargeRow[] = visible.map(({ lease }) => {
      const tenantName =
        lease.tenant.entityType === "PERSONNE_MORALE"
          ? (lease.tenant.companyName ?? "—")
          : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim() || "—";

      const reg = regByLease.get(lease.id);
      const base = {
        leaseId: lease.id,
        tenantName,
        lotNumber: lease.lot.number,
        hasRegularization: !!reg,
        regularizationIsFinalized: reg ? reg.isFinalized : false,
      };

      if (reg?.isFinalized) {
        return {
          ...base,
          totalProvisions: roundMoney(reg.totalProvisions),
          totalChargesAllocated: roundMoney(reg.totalCharges),
          balance: roundMoney(reg.balance),
        };
      }

      const totalProvisions = called.get(lease.id) ?? 0;
      const totalChargesAllocated = reg ? roundMoney(reg.totalCharges) : 0;
      return {
        ...base,
        totalProvisions,
        totalChargesAllocated,
        balance: reg ? roundMoney(totalChargesAllocated - totalProvisions) : 0,
      };
    });

    return { success: true, data: rows };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getTenantChargeDetail]", error);
    return { success: false, error: "Erreur lors du chargement du détail locataires" };
  }
}
