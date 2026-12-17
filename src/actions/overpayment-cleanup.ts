"use server";

/**
 * Nettoyage administrateur des TenantBalanceAdjustment « Avoir — trop-perçu
 * sur virement » créées à tort par la version précédente du rapprochement
 * bancaire (double comptabilisation du crédit : virement + reprise).
 *
 * Depuis le commit « fix(rapprochement): ne plus doubler le crédit… », ces
 * ajustements ne sont plus créés, mais l'historique en base reste à purger
 * pour corriger les soldes affichés.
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
        adjustments: [],
      });
    }
    for (const r of rows) {
      const group = groups.get(r.societyId);
      if (!group) continue;
      const amount = Number(r.amount);
      group.adjustments.push({
        id: r.id,
        tenantId: r.tenantId,
        tenantName: r.tenant?.displayName ?? "—",
        amount,
        dueDate: r.dueDate,
        notes: r.notes,
        reference: r.reference,
        reconciledBankTransactionId: r.reconciledBankTransactionId,
      });
      group.count += 1;
      group.totalCredited += Math.abs(amount);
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
 * - A594 : `DELETE … RETURNING` en une seule instruction — le journal et le
 *   compteur sont bâtis sur les lignes réellement supprimées par cette
 *   instruction (une ligne retirée entre-temps par une autre opération n'y
 *   figure pas ; une suppression concurrente des mêmes lignes attend le verrou
 *   de ligne puis ne les retrouve plus).
 */
export async function deleteOverpaymentAdjustments(
  societyId: string,
  ids: string[],
): Promise<ActionResult<{ deleted: number; requested: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.length === 0)) {
      return { success: false, error: "Sélection invalide : aucun ajustement n'a été supprimé." };
    }
    const requestedIds = Array.from(new Set(ids));
    if (requestedIds.length === 0) {
      return { success: true, data: { deleted: 0, requested: 0 } };
    }
    if (requestedIds.length > DELETE_MAX_IDS) {
      return {
        success: false,
        error: `Sélection trop importante (${requestedIds.length} lignes, ${DELETE_MAX_IDS} au plus) : aucun ajustement n'a été supprimé.`,
      };
    }

    const deletedRows = await prisma.$queryRaw<
      Array<{ id: string; tenantId: string; amount: number; reconciledBankTransactionId: string | null }>
    >(Prisma.sql`
      DELETE FROM "TenantBalanceAdjustment"
      WHERE "societyId" = ${societyId}
        AND "label" = ${BUGGY_LABEL}
        AND "source" = 'BANK_RECONCILIATION'
        AND "reconciledBankTransactionId" IS NOT NULL
        AND "id" = ANY(${requestedIds}::text[])
      RETURNING "id", "tenantId", "amount", "reconciledBankTransactionId"
    `);
    const deleted = deletedRows ?? [];
    if (deleted.length === 0) {
      return { success: true, data: { deleted: 0, requested: requestedIds.length } };
    }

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
        ids: deleted.map((d) => d.id),
        totalCreditRemoved:
          Math.round(deleted.reduce((s, d) => s + Math.abs(Number(d.amount)), 0) * 100) / 100,
      },
    });

    revalidatePath("/administration/trop-percu");
    revalidatePath("/locataires");
    revalidatePath("/comptabilite");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { deleted: deleted.length, requested: requestedIds.length } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteOverpaymentAdjustments]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
