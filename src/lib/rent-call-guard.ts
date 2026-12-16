import type { Prisma } from "@/generated/prisma/client";
import { invoiceCreditedAmount, type OutstandingCreditNote } from "@/lib/invoice-outstanding";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON } from "@/lib/invoice-unpaid";

/**
 * Garde « un seul appel de loyer par bail et par période » (15/12/2026).
 *
 * Un appel de loyer en compte pour un bail et une période s'il n'est ni annulé
 * ni neutralisé par ses avoirs émis (une facture validée ne s'annule pas : on
 * la neutralise par un avoir total, puis on réémet). Les cas légitimes restent
 * donc possibles : appel annulé (brouillon) ou neutralisé par avoir puis
 * réémis ; régularisation des charges et refacturation (autres types) ;
 * rectification = avoir + nouvel appel.
 *
 * Utilisé par la génération (unitaire : refus ; par lot et tâche quotidienne :
 * saut compté « déjà émis ») et par la validation (refus, ou écart du lot).
 */

export const RENT_CALL_GUARD_SELECT = {
  id: true,
  invoiceNumber: true,
  status: true,
  totalTTC: true,
  leaseId: true,
  periodStart: true,
  periodEnd: true,
  creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
} satisfies Prisma.InvoiceSelect;

export type RentCallGuardRow = {
  id: string;
  invoiceNumber: string | null;
  status: string;
  totalTTC: number;
  leaseId?: string | null;
  periodStart: Date | string | null;
  periodEnd: Date | string | null;
  creditNotes?: OutstandingCreditNote[] | null;
};

/** Appel de loyer entièrement neutralisé par ses avoirs émis (montant positif couvert). */
export function isNeutralizedByCreditNotes(invoice: Pick<RentCallGuardRow, "totalTTC" | "creditNotes">): boolean {
  if (invoice.totalTTC <= UNPAID_EPSILON) return false;
  return invoiceCreditedAmount(invoice) >= invoice.totalTTC - UNPAID_EPSILON;
}

/** L'appel compte-t-il pour sa période (ni annulé, ni neutralisé par avoir) ? */
export function isActiveRentCall(invoice: RentCallGuardRow): boolean {
  if (invoice.status === "ANNULEE") return false;
  return !isNeutralizedByCreditNotes(invoice);
}

function time(d: Date | string | null | undefined): number | null {
  return d ? new Date(d).getTime() : null;
}

/**
 * Premier appel de loyer actif qui bloque la période demandée.
 * - `contained` (génération) : appel dont la période est incluse dans
 *   [periodStart, periodEnd] — couvre la première échéance proratisée, dont le
 *   début est ramené à la date d'entrée.
 * - `exact` (validation) : même début et même fin de période.
 */
export function findBlockingRentCall<T extends RentCallGuardRow>(
  existing: readonly T[],
  period: { leaseId?: string | null; periodStart: Date | string; periodEnd: Date | string; excludeId?: string },
  mode: "contained" | "exact",
  options: { anyStatus?: boolean } = {},
): T | null {
  const start = time(period.periodStart)!;
  const end = time(period.periodEnd)!;
  for (const inv of existing) {
    if (period.excludeId && inv.id === period.excludeId) continue;
    if (period.leaseId && inv.leaseId && inv.leaseId !== period.leaseId) continue;
    const s = time(inv.periodStart);
    const e = time(inv.periodEnd);
    if (s == null || e == null) continue;
    const matches = mode === "exact" ? s === start && e === end : s >= start && e <= end;
    // `anyStatus` (tâche quotidienne, décision du 16/12/2026) : tout appel compte,
    // même annulé ou neutralisé — la tâche ne réémet jamais une période déjà
    // appelée ; la réémission passe par « Générer les appels ».
    if (matches && (options.anyStatus || isActiveRentCall(inv))) return inv;
  }
  return null;
}

const STATUS_LABELS: Record<string, string> = {
  BROUILLON: "brouillon",
  VALIDEE: "validé",
  ENVOYEE: "envoyé",
  EN_ATTENTE: "en attente",
  EN_RETARD: "en retard",
  PARTIELLEMENT_PAYE: "partiellement payé",
  PAYE: "payé",
  RELANCEE: "relancé",
  LITIGIEUX: "en litige",
  IRRECOUVRABLE: "irrécouvrable",
};

/** Message de refus clair (génération unitaire, validation). */
export function rentCallDuplicateMessage(existing: Pick<RentCallGuardRow, "invoiceNumber" | "status">): string {
  const ref = existing.invoiceNumber ? `n° ${existing.invoiceNumber}` : "brouillon sans numéro";
  const statut = STATUS_LABELS[existing.status] ?? existing.status;
  return (
    `Un appel de loyer existe déjà pour ce bail sur cette période (${ref}, ${statut}). ` +
    "Pour le remplacer, annulez le brouillon ou émettez un avoir total sur l'appel existant, puis générez le nouvel appel."
  );
}

/** Filtre des appels candidats d'un bail (société obligatoire), avant `findBlockingRentCall`. */
export function rentCallGuardWhere(
  societyId: string,
  leaseIds: string | readonly string[],
  range: { from: Date; to: Date },
  options: { emittedOnly?: boolean; anyStatus?: boolean } = {},
): Prisma.InvoiceWhereInput {
  if (!societyId) throw new Error("Garde des appels de loyer : société obligatoire");
  return {
    societyId,
    leaseId: typeof leaseIds === "string" ? leaseIds : { in: [...leaseIds] },
    invoiceType: "APPEL_LOYER",
    ...(options.anyStatus ? {} : { status: { notIn: options.emittedOnly ? ["BROUILLON", "ANNULEE"] : ["ANNULEE"] } }),
    periodStart: { gte: range.from },
    periodEnd: { lte: range.to },
  };
}

/** Clé du verrou consultatif des appels de loyer d'un bail (A516). */
export function rentCallLockKey(leaseId: string): string {
  return `rent-call:${leaseId}`;
}

/**
 * Verrou transactionnel des appels de loyer d'un bail (audit A516, 16/12/2026) :
 * `pg_advisory_xact_lock`, libéré à la fin de la transaction. À prendre AVANT la
 * lecture des appels existants (`rentCallGuardWhere`) et l'insertion, dans la
 * même transaction : deux passages simultanés de la tâche quotidienne ne peuvent
 * plus lire chacun « aucun appel » puis créer chacun leur brouillon.
 */
export async function lockLeaseRentCalls(tx: Pick<Prisma.TransactionClient, "$executeRaw">, leaseId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${rentCallLockKey(leaseId)}))`;
}
