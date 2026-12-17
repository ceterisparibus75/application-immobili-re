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

/** Conflit dans la transaction : annule l'écriture. */
class DatedDemandConflict extends Error {}

/**
 * Prépare la nouvelle demande datée, AVANT tout envoi : délai d'un an, gel des logements
 * F et G à la nouvelle date d'effet, paliers de loyer reportables. Tout refus est rendu
 * avant l'envoi : rien ne part ni ne change.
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

/** Appel de loyer émis concerné par la nouvelle date d'effet. */
export type DatedDemandInvoice = { id: string; invoiceNumber: string | null; periodStart: Date | null; periodEnd: Date | null };

/**
 * Appels de loyer émis (ni brouillon ni annulés) : ceux dont la période se termine à la
 * date de la demande ou après sont « à régulariser » (aucune correction automatique) ;
 * ceux de la période entre l'ancienne date d'effet et la demande ne sont pas régularisés
 * (décision B du 17/12/2026) et sont seulement comptés.
 */
export async function datedDemandInvoices(input: {
  societyId: string;
  leaseId: string;
  previousEffectiveDate: Date;
  effectiveDate: Date;
}): Promise<{ toRegularize: DatedDemandInvoice[]; notRegularizedCount: number }> {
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
    select: { id: true, invoiceNumber: true, periodStart: true, periodEnd: true },
  });
  const toRegularize = invoices.filter((i) => i.periodEnd && i.periodEnd.getTime() >= input.effectiveDate.getTime());
  return { toRegularize, notRegularizedCount: invoices.length - toRegularize.length };
}
