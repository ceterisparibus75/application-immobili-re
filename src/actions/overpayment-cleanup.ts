"use server";

/**
 * Nettoyage administrateur des TenantBalanceAdjustment « Avoir — trop-perçu
 * sur virement » créées par la version précédente du rapprochement bancaire.
 * Beaucoup doublaient le crédit (virement + reprise) ; d'autres portent seules
 * un crédit réel depuis la règle A02/A08 (reprise rapprochée, virement
 * partagé). Décision du 17/12/2026 « Effet affiché par ligne » : chaque ligne
 * montre le solde du locataire avant et après suppression, et seules les
 * lignes qui ne font perdre aucun crédit réel sont supprimables
 * (`src/lib/overpayment-effect.ts`) ; le serveur refait le contrôle sous
 * verrou au moment de supprimer.
 *
 * Rôle requis : ADMIN_SOCIETE par société.
 */

import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import {
  evaluateOverpaymentLines,
  loadOverpaymentEffectData,
  type OverpaymentEffectStatus,
} from "@/lib/overpayment-effect";

const BUGGY_LABEL = "Avoir — trop-perçu sur virement";

export type OverpaymentAdjustment = {
  id: string;
  tenantId: string;
  tenantName: string;
  amount: number;
  dueDate: Date;
  notes: string | null;
  reference: string | null;
  reconciledBankTransactionId: string | null;
  /** Solde du locataire avant / après suppression de cette seule ligne. */
  balanceBefore: number;
  balanceAfter: number;
  effect: OverpaymentEffectStatus;
  /** Faux : la suppression ferait perdre un crédit réel (case désactivée). */
  deletable: boolean;
};

export type OverpaymentGroup = {
  societyId: string;
  societyName: string;
  /** Nombre de lignes affichées (et seules supprimables par « Tout supprimer »). */
  count: number;
  /** Crédit cumulé des lignes affichées. */
  totalCredited: number;
  /** Nombre réel de lignes éligibles de la société (peut dépasser `count`). */
  totalCount: number;
  /** Crédit cumulé réel de toutes les lignes éligibles de la société. */
  totalCreditedAll: number;
  /** Lignes affichées supprimables (sans perte de crédit réel) et leur crédit. */
  deletableCount: number;
  deletableCredited: number;
  adjustments: OverpaymentAdjustment[];
};

/** Lignes affichées au plus (toutes sociétés confondues) et identifiants acceptés par suppression. */
const DISPLAY_LIMIT = 5000;
const DELETE_MAX_IDS = DISPLAY_LIMIT;

function eligibleWhere(societyIds: string[]) {
  return {
    societyId: { in: societyIds },
    label: BUGGY_LABEL,
    source: "BANK_RECONCILIATION",
    reconciledBankTransactionId: { not: null },
  };
}

/**
 * Liste tous les TenantBalanceAdjustment de type « trop-perçu » créés par
 * l'ancien rapprochement, groupés par société. Un ADMIN_SOCIETE ne voit que
 * sa société ; un SUPER_ADMIN voit toutes celles où il a au moins un accès.
 *
 * A592 : l'affichage est limité à DISPLAY_LIMIT lignes, mais le nombre et le
 * crédit réels de chaque société sont calculés à part (`totalCount`,
 * `totalCreditedAll`) : l'écran signale les lignes non affichées, que
 * « Tout supprimer » ne touche pas (seuls les identifiants affichés et
 * confirmés sont envoyés).
 */
export async function listOverpaymentAdjustments(): Promise<ActionResult<OverpaymentGroup[]>> {
  try {
    const context = await requireAuthenticatedActionContext();

    const memberships = await prisma.userSociety.findMany({
      where: {
        userId: context.userId,
        role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
      },
      select: { societyId: true },
    });
    const allowedSocietyIds = memberships.map((m) => m.societyId);
    if (allowedSocietyIds.length === 0) return { success: true, data: [] };

    const where = eligibleWhere(allowedSocietyIds);
    const [totals, rows] = await Promise.all([
      prisma.tenantBalanceAdjustment.groupBy({
        by: ["societyId"],
        where,
        _count: { _all: true },
        _sum: { amount: true },
      }),
      prisma.tenantBalanceAdjustment.findMany({
        where,
        select: {
          id: true,
          societyId: true,
          tenantId: true,
          amount: true,
          dueDate: true,
          notes: true,
          reference: true,
          reconciledBankTransactionId: true,
          tenant: { select: { displayName: true } },
        },
        orderBy: [{ societyId: "asc" }, { dueDate: "asc" }, { id: "asc" }],
        take: DISPLAY_LIMIT,
      }),
    ]);
    if (totals.length === 0) return { success: true, data: [] };

    const societies = await prisma.society.findMany({
      where: { id: { in: totals.map((t) => t.societyId) } },
      select: { id: true, name: true },
    });
    const names = new Map((societies ?? []).map((s) => [s.id, s.name]));

    const groups = new Map<string, OverpaymentGroup>();
    for (const t of [...totals].sort((a, b) => a.societyId.localeCompare(b.societyId))) {
      groups.set(t.societyId, {
        societyId: t.societyId,
        societyName: names.get(t.societyId) ?? "—",
        count: 0,
        totalCredited: 0,
        totalCount: t._count._all,
        totalCreditedAll: Math.abs(Number(t._sum.amount ?? 0)),
        deletableCount: 0,
        deletableCredited: 0,
        adjustments: [],
      });
    }
    // Effet de chaque ligne sur le solde : un chargement groupé par société.
    const rowsBySociety = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = rowsBySociety.get(r.societyId);
      if (list) list.push(r);
      else rowsBySociety.set(r.societyId, [r]);
    }
    for (const [societyId, societyRows] of rowsBySociety) {
      const group = groups.get(societyId);
      if (!group) continue;
      const lines = societyRows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        transactionId: r.reconciledBankTransactionId,
        amount: Number(r.amount),
      }));
      const data = await loadOverpaymentEffectData(societyId, lines);
      const effects = evaluateOverpaymentLines(data, lines, { cumulative: false });
      for (const r of societyRows) {
        const amount = Number(r.amount);
        const effect = effects.get(r.id)!;
        group.adjustments.push({
          id: r.id,
          tenantId: r.tenantId,
          tenantName: r.tenant?.displayName ?? "—",
          amount,
          dueDate: r.dueDate,
          notes: r.notes,
          reference: r.reference,
          reconciledBankTransactionId: r.reconciledBankTransactionId,
          balanceBefore: effect.balanceBefore,
          balanceAfter: effect.balanceAfter,
          effect: effect.status,
          deletable: effect.deletable,
        });
        group.count += 1;
        group.totalCredited += Math.abs(amount);
        if (effect.deletable) {
          group.deletableCount += 1;
          group.deletableCredited += Math.abs(amount);
        }
      }
    }

    const cents = (v: number) => Math.round(v * 100) / 100;
    for (const g of groups.values()) {
      g.totalCredited = cents(g.totalCredited);
      g.totalCreditedAll = cents(g.totalCreditedAll);
      g.deletableCredited = cents(g.deletableCredited);
    }
    return { success: true, data: Array.from(groups.values()) };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[listOverpaymentAdjustments]", error);
    return { success: false, error: "Erreur lors du chargement" };
  }
}

/**
 * Supprime des ajustements fantômes d'une société. Garde-fous :
 * - rôle ADMIN_SOCIETE requis sur la société
 * - seuls les enregistrements avec le label buggy, source BANK_RECONCILIATION,
 *   et un reconciledBankTransactionId non nul sont supprimés
 * - A592 / A593 : `ids` est OBLIGATOIRE — seules les lignes confirmées à
 *   l'écran sont visées (toujours scopées par société). Une liste vide
 *   supprime zéro ligne ; il n'existe plus de « tout le groupe » implicite.
 * - Effet par ligne (décision du 17/12/2026) : dans une transaction, les
 *   virements des lignes sont verrouillés (FOR UPDATE, triés, comme
 *   `payment-locks.ts`), les lignes relues, et leur effet recalculé ; une
 *   ligne qui ferait perdre un crédit réel est écartée (`refused`).
 * - A594 : `DELETE … RETURNING` dans la même transaction — le journal et le
 *   compteur sont bâtis sur les lignes réellement supprimées.
 */
export async function deleteOverpaymentAdjustments(
  societyId: string,
  ids: string[],
): Promise<ActionResult<{ deleted: number; requested: number; refused: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.length === 0)) {
      return { success: false, error: "Sélection invalide : aucun ajustement n'a été supprimé." };
    }
    const requestedIds = Array.from(new Set(ids));
    if (requestedIds.length === 0) {
      return { success: true, data: { deleted: 0, requested: 0, refused: 0 } };
    }
    if (requestedIds.length > DELETE_MAX_IDS) {
      return {
        success: false,
        error: `Sélection trop importante (${requestedIds.length} lignes, ${DELETE_MAX_IDS} au plus) : aucun ajustement n'a été supprimé.`,
      };
    }

    const candidateWhere = {
      societyId,
      label: BUGGY_LABEL,
      source: "BANK_RECONCILIATION",
      reconciledBankTransactionId: { not: null },
      id: { in: requestedIds },
    };
    const candidateSelect = { id: true, tenantId: true, amount: true, reconciledBankTransactionId: true } as const;

    const outcome = await prisma.$transaction(async (tx) => {
      const first = await tx.tenantBalanceAdjustment.findMany({ where: candidateWhere, select: candidateSelect });
      if (first.length === 0) return { deleted: [], refused: {} as Record<string, number> };
      const txIds = [...new Set(first.map((r) => r.reconciledBankTransactionId!))].sort();
      await tx.$queryRaw`
        SELECT "id" FROM "BankTransaction" WHERE "id" IN (${Prisma.join(txIds)}) ORDER BY "id" FOR UPDATE`;
      // Relecture sous verrou : une ligne supprimée ou rattachée ailleurs entre-temps disparaît.
      const locked = new Set(txIds);
      const rows = (await tx.tenantBalanceAdjustment.findMany({ where: candidateWhere, select: candidateSelect }))
        .filter((r) => r.reconciledBankTransactionId && locked.has(r.reconciledBankTransactionId))
        .sort((a, b) => a.id.localeCompare(b.id));
      const lines = rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        transactionId: r.reconciledBankTransactionId,
        amount: Number(r.amount),
      }));
      const data = await loadOverpaymentEffectData(societyId, lines, tx);
      const effects = evaluateOverpaymentLines(data, lines, { cumulative: true });
      const refused: Record<string, number> = {};
      const acceptedIds: string[] = [];
      for (const line of lines) {
        const effect = effects.get(line.id)!;
        if (effect.deletable) acceptedIds.push(line.id);
        else refused[effect.status] = (refused[effect.status] ?? 0) + 1;
      }
      if (acceptedIds.length === 0) return { deleted: [], refused };
      const deleted = await tx.$queryRaw<
        Array<{ id: string; tenantId: string; amount: number; reconciledBankTransactionId: string | null }>
      >(Prisma.sql`
        DELETE FROM "TenantBalanceAdjustment"
        WHERE "societyId" = ${societyId}
          AND "label" = ${BUGGY_LABEL}
          AND "source" = 'BANK_RECONCILIATION'
          AND "reconciledBankTransactionId" IS NOT NULL
          AND "id" = ANY(${acceptedIds}::text[])
        RETURNING "id", "tenantId", "amount", "reconciledBankTransactionId"
      `);
      return { deleted: deleted ?? [], refused };
    }, { maxWait: 10_000, timeout: 60_000 });

    const deleted = outcome.deleted;
    const refusedCount = Object.values(outcome.refused).reduce((s, n) => s + n, 0);
    const data = { deleted: deleted.length, requested: requestedIds.length, refused: refusedCount };
    if (deleted.length === 0) return { success: true, data };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "TenantBalanceAdjustment",
      entityId: societyId,
      details: {
        action: "cleanup_overpayment_adjustments",
        requested: requestedIds.length,
        deleted: deleted.length,
        refused: outcome.refused,
        ids: deleted.map((d) => d.id),
        totalCreditRemoved:
          Math.round(deleted.reduce((s, d) => s + Math.abs(Number(d.amount)), 0) * 100) / 100,
      },
    });

    revalidatePath("/administration/trop-percu");
    revalidatePath("/locataires");
    revalidatePath("/comptabilite");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteOverpaymentAdjustments]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
