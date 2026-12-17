"use server";

import { prisma } from "@/lib/prisma";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { calendarYearDateRange, parisMidnight } from "@/lib/accounting-dates";
import { chargeScopeLeaseWhere, fetchCalledProvisionsByLease, leaseOccupancyInPeriod, roundMoney } from "@/actions/charge-shared";
import { holdersForPeriod, splitAmountByHolders } from "@/lib/lease-state-at";
import { holderNameOf, regularizationHolderShares } from "@/lib/regularization-holders";

export type TenantChargeRow = {
  /** Clé unique de la ligne : un bail partagé entre titulaires donne une ligne par titulaire. */
  rowKey: string;
  leaseId: string;
  /** Titulaire de la période (A582), pas forcément le titulaire actuel du bail. */
  tenantId: string;
  tenantName: string;
  lotNumber: string;
  /** Provisions appelées (décompte finalisé, sinon lignes des appels émis). */
  totalProvisions: number;
  totalChargesAllocated: number;
  balance: number;
  hasRegularization: boolean;
  regularizationIsFinalized: boolean;
  /** Bail partagé dans l'exercice : part de ce titulaire, au prorata de ses jours. */
  sharedLease: boolean;
  /** Le titulaire de la période n'est plus le titulaire actuel du bail. */
  formerHolder: boolean;
  /** Jours de titularité dans l'exercice (bail partagé). */
  holderDays: number;
};

/**
 * Détail des charges par locataire d'un immeuble pour une année civile
 * (A98, A143, A582 à A584 — 17/12/2026) :
 *  - mêmes baux que la régularisation (`chargeScopeLeaseWhere` : contentieux
 *    compris, décompte finalisé conservé quel que soit le statut actuel) ;
 *  - décompte FINALISÉ : provisions, charges et solde viennent tous du
 *    décompte (montants réellement arrêtés), jamais des paramètres du bail ;
 *  - sinon : provisions réellement appelées (lignes de provision des appels
 *    émis et avoirs, même règle que la régularisation), sur la seule période
 *    d'occupation du bail (A142) ; charges du décompte provisoire s'il existe,
 *    solde recalculé sur ces provisions ;
 *  - titulaires de l'exercice (A582) : ceux de l'historique du bail sur la
 *    période, et non le titulaire actuel. Bail partagé : une ligne par
 *    titulaire, montants au prorata de ses jours, solde réparti comme à la
 *    facturation de la régularisation (`regularizationHolderShares`).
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

    const holderTenantSelect = { select: { entityType: true, firstName: true, lastName: true, companyName: true } };
    const [leases, regularizations] = await Promise.all([
      prisma.lease.findMany({
        where: {
          ...chargeScopeLeaseWhere({ societyId, fiscalYear: year, startBefore: range.lt }),
          lot: { buildingId },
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
          tenantHistories: {
            orderBy: { startDate: "asc" as const },
            select: { tenantId: true, startDate: true, endDate: true, tenant: holderTenantSelect },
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
          periodStart: true,
          periodEnd: true,
          totalCharges: true,
          totalProvisions: true,
          balance: true,
          isFinalized: true,
          details: true,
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

    const rows: TenantChargeRow[] = visible.flatMap(({ lease, occupancy }) => {
      const reg = regByLease.get(lease.id);
      const holderLease = { ...lease, tenantHistories: lease.tenantHistories ?? [] };

      // Titulaires de l'exercice, au prorata de leurs jours ; `balanceShares`
      // = solde du décompte réparti comme à sa facturation.
      const balanceShares = reg
        ? regularizationHolderShares({
            balance: reg.balance,
            periodStart: reg.periodStart ?? periodStart,
            periodEnd: reg.periodEnd ?? periodEnd,
            details: reg.details,
            lease: holderLease,
          })
        : null;
      const segments = balanceShares
        ? balanceShares
        : occupancy
          ? holdersForPeriod(holderLease, occupancy.start, occupancy.end)
          : [];
      const holders = segments.length > 0
        ? segments
        : [{ tenantId: lease.tenantId, start: periodStart, end: periodEnd, days: 1 }];
      const split = (amount: number) => splitAmountByHolders(amount, holders);

      let parts: Array<{ tenantId: string; days: number; provisions: number; charges: number; balance: number }>;
      if (reg?.isFinalized) {
        const charges = split(roundMoney(reg.totalCharges));
        const balances = split(roundMoney(reg.balance));
        parts = charges.map((c, i) => {
          const balance = balances[i]?.amount ?? 0;
          return { tenantId: c.tenantId, days: c.days, charges: c.amount, balance, provisions: roundMoney(c.amount - balance) };
        });
      } else {
        const provisions = split(called.get(lease.id) ?? 0);
        const charges = split(reg ? roundMoney(reg.totalCharges) : 0);
        parts = provisions.map((p, i) => {
          const chargesPart = reg ? (charges[i]?.amount ?? 0) : 0;
          return {
            tenantId: p.tenantId,
            days: p.days,
            provisions: p.amount,
            charges: chargesPart,
            balance: reg ? roundMoney(chargesPart - p.amount) : 0,
          };
        });
      }

      const sharedLease = parts.length > 1;
      return parts.map((part) => ({
        rowKey: `${lease.id}:${part.tenantId}`,
        leaseId: lease.id,
        tenantId: part.tenantId,
        tenantName: holderNameOf(holderLease, part.tenantId),
        lotNumber: lease.lot.number,
        totalProvisions: part.provisions,
        totalChargesAllocated: part.charges,
        balance: part.balance,
        hasRegularization: !!reg,
        regularizationIsFinalized: reg ? reg.isFinalized : false,
        sharedLease,
        formerHolder: part.tenantId !== lease.tenantId,
        holderDays: part.days,
      }));
    });

    return { success: true, data: rows };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getTenantChargeDetail]", error);
    return { success: false, error: "Erreur lors du chargement du détail locataires" };
  }
}
