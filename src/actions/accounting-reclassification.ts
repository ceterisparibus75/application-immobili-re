"use server";

import { revalidatePath } from "next/cache";
import type { UserRole } from "@/generated/prisma/client";
import { ensureNatureAccount } from "@/lib/accounting-automation";
import { NoOpenFiscalYearError, requireOpenFiscalYearIdForDate } from "@/lib/accounting-period";
import {
  buildReclassificationLines,
  loadRevenueReclassificationPlan,
  RECLASSIFICATION_LABEL,
  RECLASSIFICATION_SOURCE_ACCOUNT,
  reclassificationReference,
  type ReclassificationTarget,
} from "@/lib/accounting-reclassification";
import { createAuditLog } from "@/lib/audit";
import { getFullSession } from "@/lib/auth-session";
import { requireSocietyAccess } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { balancedLines } from "@/lib/journal-balance";

import type { ActionResult } from "@/actions/society";

export type RevenueReclassificationPreview = {
  alreadyDone: { entryId: string; entryDate: Date } | null;
  fiscalYear: { id: string; year: number } | null;
  targets: ReclassificationTarget[];
  totalAmount: number;
  invoiceCount: number;
  skippedClosedCount: number;
  skippedOtherYearCount: number;
  skippedAfterCutoffCount: number;
  ambiguousInvoices: { invoiceId: string; invoiceNumber: string | null; labels: string[] }[];
};

export type RevenueReclassificationResult = {
  created: boolean;
  entryId: string | null;
  totalAmount: number;
  invoiceCount: number;
};

const ALLOWED_ROLES: UserRole[] = ["SUPER_ADMIN", "ADMIN_SOCIETE", "COMPTABLE"];

/** Administrateur ou comptable de la société (pas un gestionnaire). */
async function requireAccountingAdmin(societyId: string, permission: "read" | "write"): Promise<{ userId: string }> {
  const session = await getFullSession();
  if (!session?.user?.id) throw new Error("Non authentifié");
  const access = await requireSocietyAccess(session.user.id, societyId, { minRole: "COMPTABLE", module: "comptabilite", permission });
  if (!ALLOWED_ROLES.includes(access.role)) {
    throw new Error("Réservé à l'administrateur ou au comptable de la société");
  }
  return { userId: session.user.id };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** APERÇU : montants à reclasser par compte, rien n'est écrit. */
export async function previewRevenueReclassification(
  societyId: string
): Promise<ActionResult<RevenueReclassificationPreview>> {
  try {
    await requireAccountingAdmin(societyId, "read");
    const existing = await prisma.journalEntry.findFirst({
      where: { societyId, reference: reclassificationReference(societyId) },
      select: { id: true, entryDate: true },
    });
    const plan = await loadRevenueReclassificationPlan(prisma, societyId, new Date());
    return {
      success: true,
      data: {
        alreadyDone: existing ? { entryId: existing.id, entryDate: existing.entryDate } : null,
        fiscalYear: plan.fiscalYear,
        targets: plan.targets,
        totalAmount: plan.totalAmount,
        invoiceCount: plan.invoiceCount,
        skippedClosedCount: plan.skippedClosedCount,
        skippedOtherYearCount: plan.skippedOtherYearCount,
        skippedAfterCutoffCount: plan.skippedAfterCutoffCount,
        ambiguousInvoices: plan.ambiguousInvoices,
      },
    };
  } catch (error) {
    console.error("[previewRevenueReclassification]", error);
    return { success: false, error: errorMessage(error, "Erreur lors de l'aperçu du reclassement") };
  }
}

/**
 * CRÉATION : une écriture OD par société, datée du jour, en BROUILLON (validée
 * ensuite par l'expert-comptable). Idempotente par sa référence.
 */
export async function createRevenueReclassification(
  societyId: string
): Promise<ActionResult<RevenueReclassificationResult>> {
  try {
    const { userId } = await requireAccountingAdmin(societyId, "write");
    const reference = reclassificationReference(societyId);
    const odDate = new Date();

    const outcome = await prisma.$transaction(async (tx) => {
      // A140 (audit Codex du 15/12/2026) : verrou de la société, puis contrôle
      // d'existence SOUS verrou. Deux exécutions simultanées sont sérialisées :
      // la seconde voit l'écriture de la première et ne crée rien. FOR NO KEY
      // UPDATE (règle du dépôt, relecture A560) : FOR UPDATE bloquait le FOR KEY
      // SHARE des clés étrangères et interbloquait (40P01).
      await tx.$queryRaw`SELECT "id" FROM "Society" WHERE "id" = ${societyId} FOR NO KEY UPDATE`;
      const existing = await tx.journalEntry.findFirst({
        where: { societyId, reference },
        select: { id: true },
      });
      if (existing) {
        return { created: false, entryId: existing.id, totalAmount: 0, invoiceCount: 0 };
      }

      const plan = await loadRevenueReclassificationPlan(tx, societyId, odDate);
      if (plan.targets.length === 0) {
        return { created: false, entryId: null, totalAmount: 0, invoiceCount: 0 };
      }

      const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, odDate);
      const source = await tx.accountingAccount.findUnique({
        where: { societyId_code: { societyId, code: RECLASSIFICATION_SOURCE_ACCOUNT } },
        select: { id: true },
      });
      if (!source) throw new Error(`Compte ${RECLASSIFICATION_SOURCE_ACCOUNT} introuvable`);

      const targetAccountIds: Record<string, string> = {};
      for (const target of plan.targets) {
        const account = await ensureNatureAccount(tx, societyId, target.nature);
        targetAccountIds[target.accountCode] = account.id;
      }
      const lines = buildReclassificationLines(plan.targets, source.id, targetAccountIds);
      const debit = lines.reduce((sum, line) => sum + line.debit, 0);
      const credit = lines.reduce((sum, line) => sum + line.credit, 0);
      if (lines.length < 2 || Math.abs(debit - credit) > 0.005) {
        throw new Error("Écriture de reclassement déséquilibrée");
      }

      const entry = await tx.journalEntry.create({
        data: {
          societyId,
          fiscalYearId,
          journalType: "OD",
          entryDate: odDate,
          piece: "RECLASS-706",
          label: RECLASSIFICATION_LABEL,
          reference,
          status: "BROUILLON",
          isValidated: false,
          lines: { create: balancedLines(lines) },
        },
        select: { id: true },
      });
      return {
        created: true,
        entryId: entry.id,
        totalAmount: plan.totalAmount,
        invoiceCount: plan.invoiceCount,
      };
    });

    if (outcome.created && outcome.entryId) {
      await createAuditLog({
        societyId,
        userId,
        action: "CREATE",
        entity: "JournalEntry",
        entityId: outcome.entryId,
        details: {
          source: "reclassement_produits_2026_12_14",
          totalAmount: outcome.totalAmount,
          invoiceCount: outcome.invoiceCount,
        },
      });
      revalidatePath("/comptabilite");
    }

    return { success: true, data: outcome };
  } catch (error) {
    if (!(error instanceof NoOpenFiscalYearError)) {
      console.error("[createRevenueReclassification]", error);
    }
    return { success: false, error: errorMessage(error, "Erreur lors du reclassement") };
  }
}
