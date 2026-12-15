// Périodes « facturées ailleurs » (InvoiceGenerationExclusion) — prédicat
// unique (audit Codex du 17/12/2026, A92), utilisé par la génération
// unitaire, la génération par lot, l'aperçu et la tâche quotidienne
// `generate-drafts` : aucun appel de loyer n'est créé pour une période
// marquée facturée dans un autre logiciel.

import { toParisDay } from "@/lib/paris-date";

export type InvoiceGenerationExclusionLike = {
  id?: string;
  leaseId: string;
  periodStart: Date;
  periodEnd: Date;
  reason?: string | null;
};

export const INVOICE_GENERATION_EXCLUSION_SELECT = {
  id: true,
  leaseId: true,
  periodStart: true,
  periodEnd: true,
  reason: true,
} as const;

/** Filtre Prisma des exclusions candidates (société obligatoire), avant `findPeriodExclusion`. */
export function invoiceGenerationExclusionWhere(
  societyId: string,
  leaseIds: string | readonly string[],
  range: { from: Date; to: Date },
) {
  if (!societyId) throw new Error("Exclusions de génération : société obligatoire");
  // Bornes élargies d'un jour : instants stockés à minuit local ou UTC.
  const from = new Date(range.from.getTime() - 86_400_000);
  const to = new Date(range.to.getTime() + 86_400_000);
  return {
    societyId,
    leaseId: typeof leaseIds === "string" ? leaseIds : { in: [...leaseIds] },
    periodStart: { lte: to },
    periodEnd: { gte: from },
  };
}

/**
 * Exclusion qui couvre la période demandée (jours Europe/Paris, bornes
 * incluses) : même période, ou période incluse dans la période exclue
 * (première échéance proratisée, part d'un titulaire).
 */
export function findPeriodExclusion<T extends InvoiceGenerationExclusionLike>(
  exclusions: readonly T[] | null | undefined,
  period: { leaseId: string; periodStart: Date; periodEnd: Date },
): T | null {
  const start = toParisDay(new Date(period.periodStart)).getTime();
  const end = toParisDay(new Date(period.periodEnd)).getTime();
  for (const exclusion of exclusions ?? []) {
    if (exclusion.leaseId !== period.leaseId) continue;
    const s = toParisDay(new Date(exclusion.periodStart)).getTime();
    const e = toParisDay(new Date(exclusion.periodEnd)).getTime();
    if (s <= start && e >= end) return exclusion;
  }
  return null;
}
