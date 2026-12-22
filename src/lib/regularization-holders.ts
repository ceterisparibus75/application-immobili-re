// Attribution du solde d'une régularisation de charges aux titulaires de la
// période régularisée (audit Codex du 17/12/2026, A89).
//
// Exemple : régularisation 2025 avec un changement de locataire en mars 2026 →
// le trop-perçu de 300 € revient au titulaire de 2025 (le cédant), pas au
// cessionnaire. Période partagée → prorata des jours de titularité sur
// l'occupation de la période. Une reprise contractuelle des soldes par le
// cessionnaire n'est pas modélisée.

import { holdersForPeriod, splitAmountByHolders, type TenantHistoryLike } from "@/lib/lease-state-at";
import { computePeriodOccupancy, leaseOccupancyEnd, leaseOccupancyStart } from "@/lib/rent-period";

type HolderTenant = { entityType: string; companyName: string | null; firstName: string | null; lastName: string | null };

export type RegularizationHolderInput = {
  balance: number;
  periodStart: Date;
  periodEnd: Date;
  details?: unknown;
  lease: {
    tenantId: string;
    startDate: Date;
    entryDate?: Date | null;
    endDate?: Date | null;
    exitDate?: Date | null;
    status?: string | null;
    tenantHistories?: Array<TenantHistoryLike & { tenant?: HolderTenant | null }> | null;
    /** Titulaire enregistré sur le bail : nom de repli quand aucun historique ne le décrit. */
    tenant?: HolderTenant | null;
  };
};

export type RegularizationHolderShare = {
  tenantId: string;
  tenantName: string;
  start: Date;
  end: Date;
  days: number;
  amount: number;
};

/** Nom d'un titulaire du bail : fiche de l'historique, sinon titulaire enregistré sur le bail. */
export function holderNameOf(
  lease: Pick<RegularizationHolderInput["lease"], "tenantId" | "tenantHistories" | "tenant">,
  tenantId: string,
): string {
  const fromHistory = (lease.tenantHistories ?? []).find((h) => h.tenantId === tenantId && h.tenant)?.tenant;
  return nameOf(fromHistory ?? (tenantId === lease.tenantId ? lease.tenant : null));
}

function nameOf(t: HolderTenant | null | undefined): string {
  if (!t) return "Locataire";
  const name = t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? "")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim();
  return name || "Locataire";
}

function isoDay(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** Parts du solde par titulaire de la période régularisée (montants arrondis, somme = solde). */
export function regularizationHolderShares(reg: RegularizationHolderInput): RegularizationHolderShare[] {
  const details = (reg.details && typeof reg.details === "object" ? reg.details : {}) as Record<string, unknown>;
  // Bail sans date lisible (données anciennes) : la période régularisée entière.
  const hasStart = !Number.isNaN(new Date(reg.lease.entryDate ?? reg.lease.startDate ?? Number.NaN).getTime());
  const occupancy = computePeriodOccupancy(
    reg.periodStart,
    reg.periodEnd,
    hasStart ? leaseOccupancyStart(reg.lease) : reg.periodStart,
    hasStart ? leaseOccupancyEnd(reg.lease) : null,
  );
  const start = isoDay(details.occupancyStart) ?? occupancy.occupiedStart ?? reg.periodStart;
  const end = isoDay(details.occupancyEnd) ?? occupancy.occupiedEnd ?? reg.periodEnd;
  const holders = holdersForPeriod(reg.lease, start, end);
  const split = splitAmountByHolders(reg.balance, holders.length > 0 ? holders : [{ tenantId: reg.lease.tenantId, start, end, days: 1 }]);
  return split.map((s) => ({
    tenantId: s.tenantId,
    tenantName: holderNameOf(reg.lease, s.tenantId),
    start: s.start,
    end: s.end,
    days: s.days,
    amount: s.amount,
  }));
}

/** Le décompte complet n'est communicable qu'au titulaire unique de la période. */
export function canShareFullStatement(reg: RegularizationHolderInput, tenantId: string): boolean {
  if (!tenantId || tenantId !== reg.lease.tenantId) return false;
  const details = reg.details;
  if (details && typeof details === "object" && "holders" in details) {
    if (!Array.isArray(details.holders) || !details.holders.length ||
      details.holders.some(h => h?.tenantId !== tenantId)) return false;
  }
  const shares = regularizationHolderShares(reg);
  return shares.length === 1 && shares[0].tenantId === tenantId;
}
