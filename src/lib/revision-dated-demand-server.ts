// Nouvelle demande datée (habitation, décision B du 17/12/2026) — serveur, pas de "use server".
// Règles pures : src/lib/revision-dated-demand.ts.

import { prisma } from "@/lib/prisma";
import {
  DPE_FREEZE_REFUSAL_MESSAGE,
  isDpeFreezeApplicable,
  resolveDpeClass,
  resolveIndexationRegime,
} from "@/lib/rent-revision-proposal";
import { renewalDatesOf } from "@/lib/rent-revision-loader";
import { formatDateFr, toParisDay } from "@/lib/paris-date";
import {
  datedDemandAnniversary,
  datedDemandLateRefusal,
  isDatedDemandCase,
  planRentStepShift,
} from "@/lib/revision-dated-demand";

/** Calcul présenté avant l'envoi et appliqué après son acceptation. */
export type DatedDemandPlan = {
  previousEffectiveDate: Date;
  /** Nouvelle date d'effet = jour de la demande (jour de l'envoi, Europe/Paris). */
  effectiveDate: Date;
  anniversaryDate: Date;
  previousRentHT: number;
  /** Loyer révisé : inchangé, l'indice de référence est celui de la date convenue au bail. */
  newRentHT: number;
};

export type DatedDemandPreparation = { ok: true; plan: DatedDemandPlan } | { ok: false; error: string };

/**
 * Contrôle commun de la nouvelle demande datée (relecture R15) : utilisé par l'envoi, le
 * courrier PDF (`GET /api/rent-revisions/[id]/letter`) et « Marquer notifiée ». Révision qui
 * n'est pas une demande datée à la date `demandDate` : `plan: null`. Sinon, mêmes contrôles
 * que l'envoi (`prepareDatedDemand` : délai d'un an, gel F et G, paliers) ; un refus renvoie
 * le motif.
 */
export async function datedDemandGate(
  societyId: string,
  revision: {
    id: string;
    status: string;
    effectiveDate: Date;
    notifiedAt: Date | null;
    lease: Parameters<typeof resolveIndexationRegime>[0];
  },
  demandDate: Date,
): Promise<{ ok: true; plan: DatedDemandPlan | null } | { ok: false; error: string }> {
  const regime = resolveIndexationRegime(revision.lease);
  if (
    !isDatedDemandCase(
      { regime, status: revision.status, effectiveDate: revision.effectiveDate, notifiedAt: revision.notifiedAt },
      demandDate,
    )
  ) {
    return { ok: true, plan: null };
  }
  const prepared = await prepareDatedDemand(societyId, revision.id, demandDate);
  return prepared.ok ? { ok: true, plan: prepared.plan } : prepared;
}

/** Conflit dans la transaction : annule l'écriture. */
class DatedDemandConflict extends Error {}

/**
 * Prépare la nouvelle demande datée, AVANT tout envoi ou enregistrement : délai d'un an, gel
 * des logements F et G à la nouvelle date d'effet, paliers de loyer reportables. `now` est la
 * date de la demande : jour de l'envoi (date de référence prise à la réservation), ou date
 * saisie par « Marquer notifiée » (relecture R15). Tout refus est rendu avant l'envoi : rien
 * ne part ni ne change.
 */
export async function prepareDatedDemand(
  societyId: string,
  revisionId: string,
  now: Date,
): Promise<DatedDemandPreparation> {
  const revision = await prisma.rentRevision.findFirst({
    where: { id: revisionId, lease: { societyId } },
    select: {
      id: true,
      status: true,
      notifiedAt: true,
      scheduledDate: true,
      effectiveDate: true,
      previousRentHT: true,
      newRentHT: true,
      lease: {
        select: {
          id: true,
          leaseType: true,
          indexationRegime: true,
          startDate: true,
          endDate: true,
          durationMonths: true,
          amendments: {
            where: { amendmentType: "RENOUVELLEMENT" },
            select: { amendmentType: true, effectiveDate: true },
          },
          society: { select: { naturalPersonLessor: true } },
          lot: {
            select: {
              dpeClass: true,
              building: {
                select: {
                  postalCode: true,
                  diagnostics: {
                    where: { type: { contains: "DPE", mode: "insensitive" } },
                    orderBy: { performedAt: "desc" },
                    take: 5,
                    select: { type: true, performedAt: true, result: true },
                  },
                },
              },
            },
          },
          rentSteps: { select: { id: true, label: true, startDate: true, endDate: true, rentHT: true } },
        },
      },
    },
  });
  if (!revision) return { ok: false, error: "Révision introuvable" };
  const regime = resolveIndexationRegime(revision.lease);
  if (regime !== "LOI_1989" || revision.status !== "VALIDEE" || revision.notifiedAt) {
    return { ok: false, error: "Cette révision n'appelle pas de nouvelle demande datée." };
  }

  const effectiveDate = toParisDay(now);
  const anniversaryDate = datedDemandAnniversary(revision);
  const late = datedDemandLateRefusal(anniversaryDate, effectiveDate);
  if (late) return { ok: false, error: late };

  // Gel F/G (art. 17-1, III) : apprécié à la date d'effet, il peut s'appliquer à la nouvelle.
  const dpeClass = resolveDpeClass(revision.lease.lot?.dpeClass, revision.lease.lot?.building?.diagnostics ?? []).dpeClass;
  const freezeInput = {
    regime,
    leaseType: revision.lease.leaseType,
    dpeClass,
    startDate: revision.lease.startDate,
    endDate: revision.lease.endDate,
    durationMonths: revision.lease.durationMonths,
    renewalDates: renewalDatesOf(revision.lease.amendments),
    postalCode: revision.lease.lot?.building?.postalCode ?? null,
    naturalPersonLessor: revision.lease.society?.naturalPersonLessor ?? null,
  };
  if (revision.newRentHT - revision.previousRentHT > 0.005 && isDpeFreezeApplicable(freezeInput, effectiveDate)) {
    return {
      ok: false,
      error: `${DPE_FREEZE_REFUSAL_MESSAGE} à la date de la nouvelle demande (${formatDateFr(effectiveDate)}) : aucune demande de hausse ne peut être adressée. Rien n'a été envoyé ni modifié.`,
    };
  }

  const shift = planRentStepShift(revision.lease.rentSteps, {
    previousEffectiveDate: revision.effectiveDate,
    effectiveDate,
    newRentHT: revision.newRentHT,
  });
  if (!shift.ok) return { ok: false, error: shift.reason };

  return {
    ok: true,
    plan: {
      previousEffectiveDate: revision.effectiveDate,
      effectiveDate,
      anniversaryDate,
      previousRentHT: revision.previousRentHT,
      newRentHT: revision.newRentHT,
    },
  };
}

/**
 * Enregistre la nouvelle demande datée après l'acceptation du courriel : écriture
 * conditionnelle (révision encore validée, sans demande, à l'ancienne date d'effet) de la
 * date de demande, de sa preuve et de la nouvelle date d'effet, report des paliers de loyer
 * dans la même transaction. `written: false` si la révision a changé entre-temps (rien
 * n'est écrit) ; l'appelant le signale.
 */
export async function applyDatedDemand(input: {
  revisionId: string;
  leaseId: string;
  previousEffectiveDate: Date;
  effectiveDate: Date;
  notifiedAt: Date;
  proofId: string | null;
  newRentHT: number;
}): Promise<{ written: boolean; reason?: string }> {
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.rentRevision.updateMany({
        where: {
          id: input.revisionId,
          status: "VALIDEE",
          notifiedAt: null,
          effectiveDate: input.previousEffectiveDate,
        },
        data: { notifiedAt: input.notifiedAt, notificationProofId: input.proofId, effectiveDate: input.effectiveDate },
      });
      if ((claimed?.count ?? 0) !== 1) {
        throw new DatedDemandConflict("La révision a été modifiée pendant l'envoi (date d'effet ou notification).");
      }
      const steps = await tx.leaseRentStep.findMany({
        where: { leaseId: input.leaseId },
        select: { id: true, label: true, startDate: true, endDate: true, rentHT: true },
      });
      const shift = planRentStepShift(steps, input);
      if (!shift.ok) throw new DatedDemandConflict(shift.reason);
      for (const update of shift.updates) {
        await tx.leaseRentStep.update({ where: { id: update.id }, data: update.data });
      }
    });
    return { written: true };
  } catch (error) {
    if (error instanceof DatedDemandConflict) return { written: false, reason: error.message };
    throw error;
  }
}

/** Appel de loyer émis à régulariser après une nouvelle demande datée (relecture R15). */
export type DatedDemandInvoice = {
  id: string;
  invoiceNumber: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  /** Montant facturé (TTC). */
  billedTTC: number;
  /** Montant dû à la nouvelle date d'effet (TTC), ou null si non calculable. */
  dueTTC: number | null;
  /** Facturé moins dû (TTC) : positif = trop facturé. Null si non calculable. */
  gapTTC: number | null;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Appels de loyer émis (ni brouillon ni annulés) depuis l'ancienne date d'effet, APRÈS
 * l'écriture de la nouvelle date d'effet (décision « Signaler à régulariser » du 17/12/2026,
 * relecture R15) : le loyer révisé n'est dû qu'à compter de la demande (art. 17-1, I de la
 * loi du 6 juillet 1989). Pour chacun, le montant dû est recalculé par le moteur des appels
 * (`computeRentInvoiceDraft`, qui lit la révision à sa nouvelle date d'effet et les paliers
 * reportés) ; ceux dont le montant facturé diffère du montant dû sont « à régulariser », avec
 * l'écart facturé moins dû (TTC). Les appels dont le montant dû ne peut pas être calculé sont
 * aussi listés (écart inconnu). Aucune facture n'est modifiée.
 */
export async function datedDemandInvoices(input: {
  societyId: string;
  leaseId: string;
  previousEffectiveDate: Date;
  effectiveDate: Date;
}): Promise<{ toRegularize: DatedDemandInvoice[] }> {
  const invoices = await prisma.invoice.findMany({
    where: {
      societyId: input.societyId,
      leaseId: input.leaseId,
      invoiceType: "APPEL_LOYER",
      status: { notIn: ["BROUILLON", "ANNULEE"] },
      periodStart: { not: null },
      periodEnd: { gte: input.previousEffectiveDate },
    },
    orderBy: { periodStart: "asc" },
    select: { id: true, invoiceNumber: true, periodStart: true, periodEnd: true, totalTTC: true },
  });
  const { computeRentInvoiceDraft } = await import("@/actions/invoice-shared");
  const toRegularize: DatedDemandInvoice[] = [];
  for (const invoice of invoices) {
    const draft = invoice.periodStart
      ? await computeRentInvoiceDraft(input.societyId, input.leaseId, invoice.periodStart, invoice.periodEnd)
      : null;
    const dueTTC = draft ? round2(draft.totalTTC) : null;
    const gapTTC = dueTTC === null ? null : round2(invoice.totalTTC - dueTTC);
    if (gapTTC !== null && Math.abs(gapTTC) < 0.01) continue;
    toRegularize.push({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      periodStart: invoice.periodStart,
      periodEnd: invoice.periodEnd,
      billedTTC: invoice.totalTTC,
      dueTTC,
      gapTTC,
    });
  }
  return { toRegularize };
}

const formatEuro = (n: number) =>
  `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u202f|\u00a0/g, " ")} €`;

/**
 * Phrase « à régulariser » de l'avertissement : chaque appel avec le montant facturé, le
 * montant dû et l'écart (facturé moins dû, TTC). Null s'il n'y a rien à régulariser.
 */
export function datedDemandRegularizationMessage(
  invoices: DatedDemandInvoice[],
  plan: { previousEffectiveDate: Date; effectiveDate: Date },
): string | null {
  if (invoices.length === 0) return null;
  const items = invoices.map((i) => {
    const label = i.invoiceNumber ?? "sans numéro";
    if (i.gapTTC === null || i.dueTTC === null) return `${label} (facturé ${formatEuro(i.billedTTC)} TTC, montant dû non calculable)`;
    const sign = i.gapTTC > 0 ? "+" : "−";
    return `${label} (facturé ${formatEuro(i.billedTTC)}, dû ${formatEuro(i.dueTTC)}, écart ${sign}${formatEuro(Math.abs(i.gapTTC))} TTC)`;
  });
  const total = invoices.reduce((sum, i) => sum + (i.gapTTC ?? 0), 0);
  return (
    `${invoices.length} appel(s) de loyer émis depuis le ${formatDateFr(plan.previousEffectiveDate)} sont à régulariser : ` +
    `le loyer révisé n'est dû qu'à compter de la demande (${formatDateFr(plan.effectiveDate)}). ${items.join(" ; ")}.` +
    (Math.abs(total) >= 0.01 ? ` Écart total (facturé moins dû) : ${total > 0 ? "+" : "−"}${formatEuro(Math.abs(round2(total)))} TTC.` : "") +
    ` Aucune correction automatique : voir « Impact facturation ».`
  );
}
