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
  isOverpaymentConfirmable,
  OVERPAYMENT_CONFIRMABLE_STATUSES,
  type OverpaymentConfirmableStatus,
} from "@/lib/labels/overpayment-effect";
import {
  evaluateOverpaymentLines,
  loadOverpaymentEffectData,
  previewOverpaymentGroup,
  type OverpaymentEffectData,
  type OverpaymentEffectStatus,
  type OverpaymentLine,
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
  /** Vrai : supprimable par la sélection ordinaire (doublon ou sans effet). */
  deletable: boolean;
};

/**
 * Aperçu de la confirmation d'un groupe du même motif (relecture R19) : calculé
 * comme le fera le serveur (ordre des identifiants, évaluation cumulée), soldes
 * cumulés par locataire.
 */
export type OverpaymentConfirmPreview = {
  /** Lignes affichées du motif (envoyées par le bouton de groupe). */
  lineCount: number;
  /** Lignes que la suppression retiendra. */
  acceptedCount: number;
  totalCredit: number;
  tenants: Array<{
    tenantId: string;
    tenantName: string;
    lines: number;
    creditRemoved: number;
    balanceBefore: number;
    balanceAfter: number;
  }>;
  /** Lignes que le calcul cumulé écartera (motif obtenu après les suppressions précédentes). */
  excluded: Array<{ id: string; tenantName: string; amount: number; status: OverpaymentEffectStatus }>;
};

export type OverpaymentGroup = {
  societyId: string;
  societyName: string;
  /** Lignes supprimables affichées (seules envoyées par « Tout supprimer »). */
  count: number;
  /** Crédit cumulé des lignes supprimables affichées. */
  totalCredited: number;
  /** Nombre réel de lignes éligibles de la société. */
  totalCount: number;
  /** Crédit cumulé réel de toutes les lignes éligibles de la société. */
  totalCreditedAll: number;
  /** Toutes les lignes supprimables de la société (affichées ou non). */
  deletableCount: number;
  /** Lignes non supprimables : nombre, détail par motif et échantillon affiché. */
  blockedCount: number;
  blockedByReason: Partial<Record<OverpaymentEffectStatus, number>>;
  blockedSample: OverpaymentAdjustment[];
  /**
   * Lignes supprimables seulement par confirmation spécifique (« Virement
   * introuvable », « Paiement manuel lié ») : nombre total par motif et lignes
   * affichées (5 000 au plus par passage, pour chaque société et chaque motif).
   */
  confirmableByReason: Partial<Record<OverpaymentConfirmableStatus, number>>;
  confirmable: OverpaymentAdjustment[];
  /** Aperçu cumulé de la confirmation de groupe, par motif. */
  confirmPreview: Partial<Record<OverpaymentConfirmableStatus, OverpaymentConfirmPreview>>;
  /** Lignes supprimables affichées. */
  adjustments: OverpaymentAdjustment[];
};

/**
 * Lignes SUPPRIMABLES affichées au plus par passage (toutes sociétés
 * confondues) et identifiants acceptés par suppression. Les lignes non
 * supprimables n'occupent pas cette limite (relecture R17) : elles sont
 * comptées par motif, avec un échantillon.
 */
const DISPLAY_LIMIT = 5000;
const DELETE_MAX_IDS = DISPLAY_LIMIT;
const BLOCKED_SAMPLE = 20;
/** Lignes évaluées par chargement groupé (locataires entiers). */
const EFFECT_BATCH = 10_000;

function eligibleWhere(societyIds: string[]) {
  return {
    societyId: { in: societyIds },
    label: BUGGY_LABEL,
    source: "BANK_RECONCILIATION",
    reconciledBankTransactionId: { not: null },
  };
}

const cents = (v: number) => Math.round(v * 100) / 100;

/** Identifiants par requête `IN` (bien sous la limite de 65 535 paramètres de PostgreSQL). */
const ID_CHUNK = 10_000;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type DetailRow = {
  id: string;
  societyId: string;
  tenantId: string;
  dueDate: Date;
  notes: string | null;
  reference: string | null;
  reconciledBankTransactionId: string | null;
  tenant: { displayName: string | null } | null;
};

/**
 * Liste les TenantBalanceAdjustment « trop-perçu » de l'ancien rapprochement,
 * groupés par société. Un ADMIN_SOCIETE ne voit que sa société ; un
 * SUPER_ADMIN voit toutes celles où il a au moins un accès.
 *
 * Toutes les lignes éligibles sont évaluées (effet par ligne, par lots de
 * EFFECT_BATCH) ; seules les lignes supprimables sont affichées, DISPLAY_LIMIT
 * au plus par passage : les suivantes apparaissent après suppression des
 * lignes affichées. Les lignes non supprimables sont comptées par motif et
 * un échantillon est montré, sans occuper la limite (relecture R17 : 5 000
 * lignes non supprimables en tête masquaient tout le reste).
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

    const totals = await prisma.tenantBalanceAdjustment.groupBy({
      by: ["societyId"],
      where: eligibleWhere(allowedSocietyIds),
      _count: { _all: true },
      _sum: { amount: true },
    });
    if (totals.length === 0) return { success: true, data: [] };

    const societies = await prisma.society.findMany({
      where: { id: { in: totals.map((t) => t.societyId) } },
      select: { id: true, name: true },
    });
    const names = new Map((societies ?? []).map((s) => [s.id, s.name]));

    type Evaluated = {
      id: string;
      amount: number;
      effect: ReturnType<typeof evaluateOverpaymentLines> extends Map<string, infer E> ? E : never;
    };
    const groups: OverpaymentGroup[] = [];
    const shown = new Map<string, Evaluated>();
    let remaining = DISPLAY_LIMIT;
    const previews: Array<{ group: OverpaymentGroup; reason: OverpaymentConfirmableStatus; preview: ReturnType<typeof previewOverpaymentGroup>; lineCount: number }> = [];

    for (const t of [...totals].sort((a, b) => a.societyId.localeCompare(b.societyId))) {
      const group: OverpaymentGroup = {
        societyId: t.societyId,
        societyName: names.get(t.societyId) ?? "—",
        count: 0,
        totalCredited: 0,
        totalCount: t._count._all,
        totalCreditedAll: cents(Math.abs(Number(t._sum.amount ?? 0))),
        deletableCount: 0,
        blockedCount: 0,
        blockedByReason: {},
        blockedSample: [],
        confirmableByReason: {},
        confirmable: [],
        confirmPreview: {},
        adjustments: [],
      };
      groups.push(group);
      // Limite des lignes à confirmer propre à la société et au motif (relecture R19).
      const confirmRemaining = Object.fromEntries(
        OVERPAYMENT_CONFIRMABLE_STATUSES.map((status) => [status, DISPLAY_LIMIT]),
      ) as Record<OverpaymentConfirmableStatus, number>;
      const confirmLines = Object.fromEntries(
        OVERPAYMENT_CONFIRMABLE_STATUSES.map((status) => [status, []]),
      ) as unknown as Record<OverpaymentConfirmableStatus, OverpaymentLine[]>;

      const rows = await prisma.tenantBalanceAdjustment.findMany({
        where: eligibleWhere([t.societyId]),
        select: { id: true, tenantId: true, amount: true, reconciledBankTransactionId: true },
        orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      });
      // Évaluation par lots de locataires entiers (un chargement groupé par lot),
      // puis sélection dans l'ordre des dates.
      const effects = new Map<string, Evaluated["effect"]>();
      const byTenant = new Map<string, typeof rows>();
      for (const r of rows) {
        const list = byTenant.get(r.tenantId);
        if (list) list.push(r);
        else byTenant.set(r.tenantId, [r]);
      }
      let batch: typeof rows = [];
      // Données du lot, réutilisées par l'aperçu quand la société tient en un seul lot.
      let batches = 0;
      let batchData: OverpaymentEffectData | null = null;
      const flush = async () => {
        if (batch.length === 0) return;
        const lines = batch.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          transactionId: r.reconciledBankTransactionId,
          amount: Number(r.amount),
        }));
        const data = await loadOverpaymentEffectData(t.societyId, lines);
        batches += 1;
        batchData = data;
        for (const [id, effect] of evaluateOverpaymentLines(data, lines, { cumulative: false })) effects.set(id, effect);
        batch = [];
      };
      for (const tenantRows of byTenant.values()) {
        if (batch.length > 0 && batch.length + tenantRows.length > EFFECT_BATCH) await flush();
        batch.push(...tenantRows);
      }
      await flush();

      for (const r of rows) {
        const amount = Number(r.amount);
        const effect = effects.get(r.id)!;
        if (effect.deletable) {
          group.deletableCount += 1;
          if (remaining > 0) {
            remaining -= 1;
            shown.set(r.id, { id: r.id, amount, effect });
            group.count += 1;
            group.totalCredited += Math.abs(amount);
          }
        } else if (isOverpaymentConfirmable(effect.status)) {
          group.confirmableByReason[effect.status] = (group.confirmableByReason[effect.status] ?? 0) + 1;
          if (confirmRemaining[effect.status] > 0) {
            confirmRemaining[effect.status] -= 1;
            shown.set(r.id, { id: r.id, amount, effect });
            group.confirmable.push({ id: r.id } as OverpaymentAdjustment);
            confirmLines[effect.status].push({ id: r.id, tenantId: r.tenantId, transactionId: r.reconciledBankTransactionId, amount });
          }
        } else {
          group.blockedCount += 1;
          group.blockedByReason[effect.status] = (group.blockedByReason[effect.status] ?? 0) + 1;
          if (group.blockedSample.length < BLOCKED_SAMPLE) {
            shown.set(r.id, { id: r.id, amount, effect });
            group.blockedSample.push({ id: r.id } as OverpaymentAdjustment);
          }
        }
      }
      group.totalCredited = cents(group.totalCredited);

      // Aperçu cumulé de chaque confirmation de groupe : mêmes lignes, même ordre et même
      // calcul que la suppression. Quand toute la société tient en un seul lot, ses
      // données couvrent déjà ces lignes (virements, reprises et locataires concernés) :
      // pas de rechargement (relecture R20). Sinon, chargement des seules lignes, comme
      // le serveur.
      for (const reason of OVERPAYMENT_CONFIRMABLE_STATUSES) {
        const lines = confirmLines[reason];
        if (lines.length === 0) continue;
        const data = batches === 1 && batchData ? batchData : await loadOverpaymentEffectData(t.societyId, lines);
        previews.push({ group, reason, preview: previewOverpaymentGroup(data, lines, reason), lineCount: lines.length });
      }
    }

    // Noms des locataires des aperçus (locataires de lignes montrées).
    const previewTenantIds = [...new Set(previews.flatMap((p) => [
      ...p.preview.tenants.map((x) => x.tenantId),
      ...p.preview.excluded.map((x) => x.tenantId),
    ]))];
    const tenantNames = new Map<string, string>();
    for (const ids of chunks(previewTenantIds, ID_CHUNK)) {
      const found = (await prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })) ?? [];
      for (const x of found) tenantNames.set(x.id, x.displayName ?? "—");
    }
    for (const { group, reason, preview, lineCount } of previews) {
      group.confirmPreview[reason] = {
        lineCount,
        acceptedCount: preview.acceptedIds.length,
        totalCredit: preview.totalCredit,
        tenants: preview.tenants
          .map((x) => ({ ...x, tenantName: tenantNames.get(x.tenantId) ?? "—" }))
          .sort((a, b) => a.tenantName.localeCompare(b.tenantName, "fr")),
        excluded: preview.excluded.map((x) => ({
          id: x.id,
          tenantName: tenantNames.get(x.tenantId) ?? "—",
          amount: x.amount,
          status: x.status,
        })),
      };
    }

    // Détail (locataire, notes) des seules lignes montrées, lu par tranches : jamais plus
    // de 65 535 paramètres dans une requête PostgreSQL (relecture R20).
    const details: DetailRow[] = [];
    for (const ids of chunks([...shown.keys()], ID_CHUNK)) {
      const part = await prisma.tenantBalanceAdjustment.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            societyId: true,
            tenantId: true,
            dueDate: true,
            notes: true,
            reference: true,
            reconciledBankTransactionId: true,
            tenant: { select: { displayName: true } },
          },
        });
      details.push(...(part ?? []));
    }
    details.sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const byId = new Map<string, OverpaymentAdjustment>();
    for (const r of details) {
      const e = shown.get(r.id);
      if (!e) continue;
      byId.set(r.id, {
        id: r.id,
        tenantId: r.tenantId,
        tenantName: r.tenant?.displayName ?? "—",
        amount: e.amount,
        dueDate: r.dueDate,
        notes: r.notes,
        reference: r.reference,
        reconciledBankTransactionId: r.reconciledBankTransactionId,
        balanceBefore: e.effect.balanceBefore,
        balanceAfter: e.effect.balanceAfter,
        effect: e.effect.status,
        deletable: e.effect.deletable,
      });
    }
    for (const g of groups) {
      g.blockedSample = g.blockedSample.map((x) => byId.get(x.id)).filter((x): x is OverpaymentAdjustment => Boolean(x));
      g.confirmable = g.confirmable.map((x) => byId.get(x.id)).filter((x): x is OverpaymentAdjustment => Boolean(x));
    }
    for (const r of details) {
      const item = byId.get(r.id);
      if (!item?.deletable) continue;
      groups.find((g) => g.societyId === r.societyId)?.adjustments.push(item);
    }

    return { success: true, data: groups };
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
 * - Confirmation spécifique (décision du 17/12/2026) : « Virement introuvable »
 *   et « Paiement manuel lié » ne sont supprimés que si `options.confirm` vaut
 *   ce motif ; l'appel ne retient alors QUE les lignes de ce motif (recalculé
 *   sous verrou), jamais les doublons ordinaires ni un autre motif. « Crédit
 *   réel » et « Crédit désigné » ne sont jamais supprimés.
 */
export async function deleteOverpaymentAdjustments(
  societyId: string,
  ids: string[],
  options: { confirm?: OverpaymentConfirmableStatus } = {},
): Promise<ActionResult<{
  deleted: number;
  requested: number;
  refused: number;
  refusedByReason: Partial<Record<OverpaymentEffectStatus, number>>;
}>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "delete" });

    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.length === 0)) {
      return { success: false, error: "Sélection invalide : aucun ajustement n'a été supprimé." };
    }
    const confirm = options?.confirm;
    if (confirm !== undefined && !isOverpaymentConfirmable(confirm)) {
      return { success: false, error: "Confirmation invalide : aucun ajustement n'a été supprimé." };
    }
    const requestedIds = Array.from(new Set(ids));
    if (requestedIds.length === 0) {
      return { success: true, data: { deleted: 0, requested: 0, refused: 0, refusedByReason: {} } };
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
      if (first.length === 0) return { deleted: [], refused: {} as Record<string, number>, reasons: {} as Record<string, number> };
      const txIds = [...new Set(first.map((r) => r.reconciledBankTransactionId!))].sort();
      // Ordre des verrous : virements (triés, comme payment-locks.ts), puis les reprises
      // visées (triées) — une reprise modifiée par une opération en cours (rapprochement,
      // fusion) est relue après sa validation (relecture R17, cas C4).
      await tx.$queryRaw`
        SELECT "id" FROM "BankTransaction" WHERE "id" IN (${Prisma.join(txIds)}) ORDER BY "id" FOR UPDATE`;
      const adjustmentIds = first.map((r) => r.id).sort();
      await tx.$queryRaw`
        SELECT "id" FROM "TenantBalanceAdjustment" WHERE "id" IN (${Prisma.join(adjustmentIds)}) ORDER BY "id" FOR UPDATE`;
      // Relecture sous verrou : une ligne supprimée, rapprochée ou rattachée à un autre
      // virement entre-temps est écartée.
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
      const accept = confirm
        ? (status: OverpaymentEffectStatus) => status === confirm
        : (status: OverpaymentEffectStatus) => status === "DOUBLON" || status === "SANS_EFFET";
      const effects = evaluateOverpaymentLines(data, lines, { cumulative: true, accept });
      const refused: Record<string, number> = {};
      const reasons: Record<string, number> = {};
      const acceptedIds: string[] = [];
      for (const line of lines) {
        const effect = effects.get(line.id)!;
        if (accept(effect.status)) {
          acceptedIds.push(line.id);
          reasons[effect.status] = (reasons[effect.status] ?? 0) + 1;
        } else refused[effect.status] = (refused[effect.status] ?? 0) + 1;
      }
      if (acceptedIds.length === 0) return { deleted: [], refused, reasons };
      const deleted = await tx.$queryRaw<
        Array<{ id: string; tenantId: string; amount: number; reconciledBankTransactionId: string | null }>
      >(Prisma.sql`
        DELETE FROM "TenantBalanceAdjustment"
        WHERE "societyId" = ${societyId}
          AND "label" = ${BUGGY_LABEL}
          AND "source" = 'BANK_RECONCILIATION'
          AND "reconciledBankTransactionId" IS NOT NULL
          AND "reconciledBankTransactionId" = ANY(${txIds}::text[])
          AND "id" = ANY(${acceptedIds}::text[])
        RETURNING "id", "tenantId", "amount", "reconciledBankTransactionId"
      `);
      return { deleted: deleted ?? [], refused, reasons };
    }, { maxWait: 10_000, timeout: 60_000 });

    const deleted = outcome.deleted;
    const refusedCount = Object.values(outcome.refused).reduce((s, n) => s + n, 0);
    const data = {
      deleted: deleted.length,
      requested: requestedIds.length,
      refused: refusedCount,
      refusedByReason: outcome.refused as Partial<Record<OverpaymentEffectStatus, number>>,
    };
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
        // Motif de chaque suppression (évalué sous verrou) et confirmation spécifique éventuelle.
        reasons: outcome.reasons,
        confirmation: confirm ?? null,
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
