"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { Prisma } from "@/generated/prisma/client";
import {
  detectAccountAnomalies,
  findUnbalancedEntriesByAccount,
  type AccountAnomaly,
} from "@/lib/account-anomalies";
import {
  ACCOUNT_REVIEW_LINE_SELECT,
  accountReviewLinesWhere,
  computeAccountMovementFingerprints,
  emptyMovementFingerprint,
  loadAccountMovementFingerprints,
  reviewFreshness,
  type AccountMovementFingerprint,
} from "@/lib/account-review-fingerprint";
import {
  buildAccountReviewBoard,
  getAccountReviewCycle,
  type AccountReviewBoard,
  type AccountReviewFreshness,
  type AccountReviewRow,
  type AccountReviewUpdate,
} from "@/lib/account-review-utils";

export type {
  AccountReviewBoard,
  AccountReviewCycle,
  AccountReviewFreshness,
  AccountReviewRow,
  AccountReviewUpdate,
} from "@/lib/account-review-utils";

const updateReviewSchema = z.object({
  fiscalYearId: z.string().cuid(),
  accountId: z.string().cuid(),
  /** Absent = statut inchangé (enregistrement d'une note seule, A163). */
  status: z.enum(["TODO", "IN_PROGRESS", "JUSTIFIED", "REVIEWED", "ISSUE"]).optional(),
  /** Absent = note inchangée ; null ou vide = note effacée. */
  note: z.string().max(5000).optional().nullable(),
  /** Revalidation explicite d'un compte déjà revu : nouveau réviseur, nouvelle date, nouvelle empreinte. */
  revalidate: z.boolean().optional(),
  /** Condensé des mouvements affichés à l'écran au moment de la validation (A161). */
  movementsHash: z.string().max(128).optional(),
});

/** Message affiché quand les mouvements ont changé entre l'affichage et la validation. */
const MOVEMENTS_CHANGED_BEFORE_VALIDATION =
  "Les mouvements de ce compte ont changé depuis l'affichage : actualisez le tableau et contrôlez-les avant de valider.";

/** Message de refus d'une modification sur un exercice clôturé (A162). */
function closedFiscalYearMessage(year: number): string {
  return `L'exercice ${year} est clôturé : la révision des comptes n'est plus modifiable.`;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export async function getAccountReviewBoard(
  societyId: string,
  fiscalYearId: string
): Promise<ActionResult<AccountReviewBoard>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: { id: fiscalYearId, societyId },
      select: { id: true, startDate: true, endDate: true, isClosed: true },
    });
    if (!fiscalYear) return { success: false, error: "Exercice introuvable" };

    const [accounts, lines, reviews] = await Promise.all([
      prisma.accountingAccount.findMany({
        where: { societyId, isActive: true },
        select: { id: true, code: true, label: true, type: true },
        orderBy: { code: "asc" },
      }),
      prisma.journalEntryLine.findMany({
        where: accountReviewLinesWhere(societyId, fiscalYear),
        select: ACCOUNT_REVIEW_LINE_SELECT,
      }),
      prisma.accountReview.findMany({
        where: { societyId, fiscalYearId },
        select: {
          accountId: true,
          status: true,
          note: true,
          reviewedAt: true,
          reviewedById: true,
          reviewedFingerprint: true,
        },
      }),
    ]);

    const fingerprints = computeAccountMovementFingerprints(lines);
    const reviewByAccount = new Map(reviews.map((review) => [review.accountId, review]));
    const rows: AccountReviewRow[] = accounts.map((account) => {
      const fingerprint = fingerprints.get(account.id) ?? emptyMovementFingerprint();
      const review = reviewByAccount.get(account.id);
      const status = review?.status ?? "TODO";
      return {
        accountId: account.id,
        code: account.code,
        label: account.label,
        classe: account.type,
        cycle: getAccountReviewCycle(account.code),
        totalDebit: roundCents(fingerprint.debitCents / 100),
        totalCredit: roundCents(fingerprint.creditCents / 100),
        balance: roundCents(fingerprint.balanceCents / 100),
        lineCount: fingerprint.lineCount,
        movementsHash: fingerprint.hash,
        status,
        note: review?.note ?? null,
        reviewedAt: review?.reviewedAt ?? null,
        reviewedById: review?.reviewedById ?? null,
        freshness: status === "REVIEWED" ? reviewFreshness(review?.reviewedFingerprint, fingerprint) : null,
      };
    });

    return {
      success: true,
      data: buildAccountReviewBoard(fiscalYearId, fiscalYear.isClosed, rows),
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getAccountReviewBoard]", error);
    return { success: false, error: "Erreur lors du chargement de la révision" };
  }
}

export async function updateAccountReview(
  societyId: string,
  input: z.infer<typeof updateReviewSchema>
): Promise<ActionResult<AccountReviewUpdate>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = updateReviewSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((error) => error.message).join(", "),
      };
    }

    const [fiscalYear, account] = await Promise.all([
      prisma.fiscalYear.findFirst({
        where: { id: parsed.data.fiscalYearId, societyId },
        select: { id: true, startDate: true, endDate: true },
      }),
      prisma.accountingAccount.findFirst({
        where: { id: parsed.data.accountId, societyId, isActive: true },
        select: { id: true },
      }),
    ]);
    if (!fiscalYear) return { success: false, error: "Exercice introuvable" };
    if (!account) return { success: false, error: "Compte introuvable" };

    const reviewKey = {
      societyId_fiscalYearId_accountId: {
        societyId,
        fiscalYearId: parsed.data.fiscalYearId,
        accountId: parsed.data.accountId,
      },
    };

    const outcome = await prisma.$transaction(async (tx) => {
      // Verrou de l'exercice (A162) : une révision ne se modifie plus une fois l'exercice
      // clôturé ; la clôture, qui met à jour la même ligne, attend la fin de cette transaction.
      const locked = await tx.$queryRaw<Array<{ isClosed: boolean; year: number }>>`
        SELECT "isClosed", "year" FROM "FiscalYear"
        WHERE "id" = ${fiscalYear.id} AND "societyId" = ${societyId}
        FOR UPDATE`;
      const lockedYear = locked?.[0];
      if (!lockedYear) return { error: "Exercice introuvable" } as const;
      if (lockedYear.isClosed) return { error: closedFiscalYearMessage(lockedYear.year) } as const;

      const existing = await tx.accountReview.findUnique({
        where: reviewKey,
        select: { status: true, note: true, reviewedAt: true, reviewedById: true, reviewedFingerprint: true },
      });
      const status = parsed.data.status ?? existing?.status ?? "TODO";
      const note = parsed.data.note === undefined
        ? existing?.note ?? null
        : parsed.data.note?.trim() ? parsed.data.note.trim() : null;

      // Réviseur, date et empreinte ne changent qu'à une (re)validation (A163) : passage à
      // « Revu » depuis un autre statut, ou revalidation explicite. Une note sur un compte
      // déjà revu ne les touche pas.
      const stamp = status === "REVIEWED"
        && (existing?.status !== "REVIEWED" || !existing.reviewedAt || parsed.data.revalidate === true);

      let reviewedFingerprint: AccountMovementFingerprint | null = null;
      let freshness: AccountReviewFreshness | null = null;
      if (status === "REVIEWED") {
        const fingerprints = await loadAccountMovementFingerprints(tx, societyId, fiscalYear, [account.id]);
        const current = fingerprints.get(account.id) ?? emptyMovementFingerprint();
        if (stamp) {
          // Empreinte des mouvements validés (A161) : la révision redevient « à revoir » dès
          // qu'ils changent. Refus si l'écran affichait d'autres mouvements que ceux en base.
          if (parsed.data.movementsHash && parsed.data.movementsHash !== current.hash) {
            return { error: MOVEMENTS_CHANGED_BEFORE_VALIDATION } as const;
          }
          reviewedFingerprint = current;
          freshness = "CURRENT";
        } else {
          freshness = reviewFreshness(existing?.reviewedFingerprint, current);
        }
      }

      const stampedAt = new Date();
      const reviewFields = stamp
        ? { reviewedAt: stampedAt, reviewedById: context.userId, reviewedFingerprint: reviewedFingerprint ?? Prisma.DbNull }
        : status === "REVIEWED"
          ? {}
          : { reviewedAt: null, reviewedById: null, reviewedFingerprint: Prisma.DbNull };

      await tx.accountReview.upsert({
        where: reviewKey,
        update: { status, note, ...reviewFields },
        create: {
          societyId,
          fiscalYearId: parsed.data.fiscalYearId,
          accountId: parsed.data.accountId,
          status,
          note,
          ...reviewFields,
        },
      });
      const review: AccountReviewUpdate = {
        accountId: parsed.data.accountId,
        status,
        note,
        reviewedAt: stamp ? stampedAt : status === "REVIEWED" ? existing?.reviewedAt ?? null : null,
        reviewedById: stamp ? context.userId : status === "REVIEWED" ? existing?.reviewedById ?? null : null,
        freshness,
      };
      return { status, reviewedFingerprint, noteOnly: parsed.data.status === undefined, review } as const;
    });
    if ("error" in outcome) return { success: false, error: outcome.error };
    const { reviewedFingerprint } = outcome;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "AccountReview",
      entityId: parsed.data.accountId,
      details: {
        fiscalYearId: parsed.data.fiscalYearId,
        status: outcome.status,
        ...(outcome.noteOnly ? { event: "NOTE" } : {}),
        ...(reviewedFingerprint
          ? {
              balanceCents: reviewedFingerprint.balanceCents,
              lineCount: reviewedFingerprint.lineCount,
            }
          : {}),
      },
    });

    revalidatePath("/comptabilite/revision");
    // La page applique ces champs à la seule ligne concernée, sans recharger le tableau (A164).
    return { success: true, data: outcome.review };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateAccountReview]", error);
    return { success: false, error: "Erreur lors de la mise à jour de la révision" };
  }
}

const accountAnomaliesSchema = z.object({
  accountId: z.string().cuid(),
  fiscalYearId: z.string().cuid(),
});

/**
 * Retourne la liste des anomalies détectées sur un compte pour un exercice.
 * Alimente le dialog de détails ouvert depuis le badge « N anomalies »
 * dans la page de révision. Chargé en lazy côté client.
 */
export async function getAccountAnomalies(
  societyId: string,
  accountId: string,
  fiscalYearId: string
): Promise<ActionResult<{ anomalies: AccountAnomaly[] }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const parsed = accountAnomaliesSchema.safeParse({ accountId, fiscalYearId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((error) => error.message).join(", "),
      };
    }

    const anomalies = await detectAccountAnomalies(
      societyId,
      parsed.data.accountId,
      parsed.data.fiscalYearId
    );

    return { success: true, data: { anomalies } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getAccountAnomalies]", error);
    return { success: false, error: "Erreur lors de la détection des anomalies" };
  }
}

const accountsAnomalyCountsSchema = z.object({
  fiscalYearId: z.string().cuid(),
  accountIds: z.array(z.string().cuid()).max(500),
});

/**
 * Retourne un comptage d'anomalies par compte (clé = accountId). Permet au
 * tableau de révision d'afficher le badge « N anomalies » sans faire N
 * round-trips. Chaque compte est détecté en parallèle, borné à 500 comptes
 * (au-delà la révision est de toute façon ingérable).
 */
export async function getAccountsAnomalyCounts(
  societyId: string,
  input: z.infer<typeof accountsAnomalyCountsSchema>
): Promise<ActionResult<{ counts: Record<string, number> }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const parsed = accountsAnomalyCountsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((error) => error.message).join(", "),
      };
    }

    if (parsed.data.accountIds.length === 0) {
      return { success: true, data: { counts: {} } };
    }

    // Écritures déséquilibrées calculées UNE fois pour l'exercice (relecture
    // R17, M1), puis réparties par compte.
    const fiscalYear = await prisma.fiscalYear.findFirst({
      where: { id: parsed.data.fiscalYearId, societyId },
      select: { startDate: true, endDate: true },
    });
    if (!fiscalYear) return { success: true, data: { counts: {} } };
    const unbalancedByAccount = await findUnbalancedEntriesByAccount(societyId, fiscalYear);

    const results = await Promise.all(
      parsed.data.accountIds.map(async (accountId) => {
        const anomalies = await detectAccountAnomalies(
          societyId,
          accountId,
          parsed.data.fiscalYearId,
          unbalancedByAccount
        );
        return [accountId, anomalies.length] as const;
      })
    );

    const counts: Record<string, number> = {};
    for (const [accountId, count] of results) {
      if (count > 0) counts[accountId] = count;
    }

    return { success: true, data: { counts } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getAccountsAnomalyCounts]", error);
    return { success: false, error: "Erreur lors du calcul des anomalies" };
  }
}
