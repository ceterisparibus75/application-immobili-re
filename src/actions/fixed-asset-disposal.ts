"use server";

/**
 * Parcours de sortie d'une immobilisation (cession ou mise au rebut) —
 * décision du 16/12/2026 « Créer le parcours ».
 *
 * Ordre des verrous (règle de la comptabilité et du module) :
 * 1) exercice (FOR SHARE, `requireOpenFiscalYearIdForDate` / `lockDraftJournalEntries`),
 * 2) écritures existantes (FOR UPDATE, annulation seulement) puis leurs lignes,
 * 3) dotations de l'immobilisation (FOR UPDATE, triées par id),
 * 4) immobilisation (FOR NO KEY UPDATE : ligne parente, les clés étrangères
 *    des dotations et écritures restent permises ; conflit avec la génération
 *    des dotations, qui prend FOR UPDATE, et avec une autre sortie).
 * Jamais de verrou sur Society.
 */

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import { getAccountingDateParts } from "@/lib/accounting-dates";
import {
  ClosedFiscalYearError,
  JournalEntryNotEditableError,
  lockDraftJournalEntries,
  NoOpenFiscalYearError,
  requireOpenFiscalYearIdForDate,
} from "@/lib/accounting-period";
import {
  buildDisposalExitLines,
  buildDisposalSaleLines,
  buildFixedAssetDisposalPlan,
  DISPOSAL_ACCOUNTS,
  FixedAssetDisposalError,
  pickAccountByPrefix,
  restoredLinesAfterDisposal,
  type DisposalLineState,
} from "@/lib/fixed-asset-disposal";
import { DEPRECIATION_LINE_TO_POST_WHERE, isFixedAssetExited } from "@/lib/fixed-asset-depreciation";
import { balancedLines, JournalBalanceError } from "@/lib/journal-balance";
import { assertEntriesNotLettered, LetteredLineError, lockEntryLines } from "@/lib/lettering-guards";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import {
  cancelFixedAssetDisposalSchema,
  disposeFixedAssetSchema,
  type CancelFixedAssetDisposalInput,
  type DisposeFixedAssetInput,
} from "@/validations/fixed-asset";
import type { Prisma } from "@/generated/prisma/client";

const REVALIDATE_PATH = "/comptabilite/immobilisations";

const ALREADY_DISPOSED = "Cette immobilisation est déjà sortie du patrimoine : rechargez la page.";

type LineRow = DisposalLineState;

function lineState(line: { id: string; fiscalYear: number; amount: number; status: string; journalEntryId: string | null }): LineRow {
  return {
    id: line.id,
    fiscalYear: line.fiscalYear,
    amount: line.amount,
    status: line.status as DisposalLineState["status"],
    journalEntryId: line.journalEntryId,
  };
}

/** Jour civil (calendrier parisien) de la date saisie, à minuit UTC comme une date « AAAA-MM-JJ ». */
function civilDay(date: Date): Date {
  const { year, month, day } = getAccountingDateParts(date);
  return new Date(Date.UTC(year, month - 1, day));
}

async function resolveDisposalAccount(
  societyId: string,
  spec: (typeof DISPOSAL_ACCOUNTS)[keyof typeof DISPOSAL_ACCOUNTS]
): Promise<string> {
  const candidates = await prisma.accountingAccount.findMany({
    where: { societyId, isActive: true, code: { startsWith: spec.prefix } },
    select: { id: true, code: true },
  });
  const existing = pickAccountByPrefix(candidates ?? [], spec.prefix);
  if (existing) return existing.id;
  const created = await prisma.accountingAccount.upsert({
    where: { societyId_code: { societyId, code: spec.code } },
    update: { isActive: true },
    create: { societyId, code: spec.code, label: spec.label, type: spec.type, isActive: true },
    select: { id: true },
  });
  return created.id;
}

async function lockAssetForDisposal(
  tx: Prisma.TransactionClient,
  societyId: string,
  fixedAssetId: string
): Promise<{ status: string; disposalDate: Date | null } | null> {
  await tx.$queryRaw`
    SELECT "id" FROM "FixedAssetDepreciationLine"
    WHERE "fixedAssetId" = ${fixedAssetId}
    ORDER BY "id"
    FOR UPDATE`;
  const rows = await tx.$queryRaw<Array<{ status: string; disposalDate: Date | null }>>`
    SELECT "status", "disposalDate" FROM "FixedAsset"
    WHERE "id" = ${fixedAssetId} AND "societyId" = ${societyId}
    FOR NO KEY UPDATE`;
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

export async function disposeFixedAsset(
  societyId: string,
  input: DisposeFixedAssetInput
): Promise<ActionResult<{ journalEntryIds: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

    const parsed = disposeFixedAssetSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }
    const data = parsed.data;
    const disposalDate = civilDay(data.disposalDate);
    const today = civilDay(new Date());
    if (disposalDate.getTime() > today.getTime()) {
      return { success: false, error: "La date de sortie ne peut pas être postérieure à aujourd'hui." };
    }

    // Anti-IDOR : l'immobilisation appartient à la société active.
    const asset = await prisma.fixedAsset.findFirst({
      where: { id: data.fixedAssetId, societyId },
      select: {
        id: true,
        name: true,
        status: true,
        disposalDate: true,
        acquisitionDate: true,
        serviceStartDate: true,
        depreciableBase: true,
        residualValue: true,
        durationMonths: true,
        assetAccountId: true,
        depreciationAccountId: true,
        expenseAccountId: true,
        depreciationLines: {
          select: { id: true, fiscalYear: true, amount: true, status: true, journalEntryId: true },
        },
      },
    });
    if (!asset) return { success: false, error: "Immobilisation introuvable" };
    if (isFixedAssetExited(asset.status) || asset.disposalDate) return { success: false, error: ALREADY_DISPOSED };

    const salePrice = data.salePrice ?? null;
    const planInput = {
      asset: {
        depreciableBase: asset.depreciableBase,
        residualValue: asset.residualValue,
        serviceStartDate: asset.serviceStartDate,
        durationMonths: asset.durationMonths,
        acquisitionDate: asset.acquisitionDate,
      },
      disposalDate,
      salePrice,
    };
    // Contrôle préalable (message immédiat) ; refait sous verrou plus bas.
    const preview = buildFixedAssetDisposalPlan({ ...planInput, lines: asset.depreciationLines.map(lineState) });

    // Comptes de sortie : compte existant du préfixe (675, 775, 462), créé à
    // défaut avec le libellé du plan comptable général.
    const netBookValueAccountId = preview.netBookValueCents > 0
      ? await resolveDisposalAccount(societyId, DISPOSAL_ACCOUNTS.netBookValue)
      : null;
    const saleAccounts = preview.priceCents != null
      ? {
          receivable: await resolveDisposalAccount(societyId, DISPOSAL_ACCOUNTS.saleReceivable),
          proceeds: await resolveDisposalAccount(societyId, DISPOSAL_ACCOUNTS.saleProceeds),
        }
      : null;

    const result = await prisma.$transaction(async (tx) => {
      // 1) Exercice de la date de sortie : ouvert, verrou partagé.
      const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, disposalDate);

      // 3) et 4) Dotations puis immobilisation, relues sous verrou : une
      // seconde sortie simultanée attend, puis voit l'actif sorti.
      const locked = await lockAssetForDisposal(tx, societyId, asset.id);
      if (!locked) throw new FixedAssetDisposalError("Immobilisation introuvable");
      if (isFixedAssetExited(locked.status) || locked.disposalDate) throw new FixedAssetDisposalError(ALREADY_DISPOSED);

      const lines = ((await tx.fixedAssetDepreciationLine.findMany({
        where: { fixedAssetId: asset.id },
        select: { id: true, fiscalYear: true, amount: true, status: true, journalEntryId: true },
      })) ?? []).map(lineState);
      const plan = buildFixedAssetDisposalPlan({ ...planInput, lines });
      if (plan.netBookValueCents > 0 && !netBookValueAccountId) {
        throw new FixedAssetDisposalError("Le plan d'amortissement a changé entre-temps : rechargez la page.");
      }

      const createdIds: string[] = [];
      // Dotation jusqu'à la sortie (6811 / 28), rattachée à la dotation de
      // l'année de sortie ramenée au prorata.
      let depreciationEntryId: string | null = null;
      if (plan.complementCents > 0) {
        const amount = plan.complementCents / 100;
        const entry = await tx.journalEntry.create({
          data: {
            societyId,
            fiscalYearId,
            journalType: "OD",
            entryDate: disposalDate,
            piece: `AMORT-${asset.name}-${plan.disposalYear}`,
            label: `Dotation amortissement jusqu'à la sortie - ${asset.name}`,
            reference: asset.id,
            status: "BROUILLON",
            lines: {
              create: balancedLines([
                {
                  accountId: asset.expenseAccountId,
                  debit: amount,
                  credit: 0,
                  label: `Dotation ${plan.disposalYear} jusqu'à la sortie - ${asset.name}`,
                },
                {
                  accountId: asset.depreciationAccountId,
                  debit: 0,
                  credit: amount,
                  label: `Amortissement cumulé ${plan.disposalYear} - ${asset.name}`,
                },
              ]),
            },
          },
          select: { id: true },
        });
        depreciationEntryId = entry.id;
        createdIds.push(entry.id);
      }

      if (plan.disposalLine) {
        const updated = await tx.fixedAssetDepreciationLine.updateMany({
          where: { id: plan.disposalLine.id, fixedAssetId: asset.id, ...DEPRECIATION_LINE_TO_POST_WHERE },
          data: {
            amount: plan.disposalLine.amount,
            accumulatedAmount: plan.disposalLine.accumulatedAmount,
            netBookValue: plan.disposalLine.netBookValue,
            status: plan.disposalLine.skip ? "SKIPPED" : "POSTED",
            journalEntryId: depreciationEntryId,
          },
        });
        if (updated.count !== 1) {
          throw new FixedAssetDisposalError("La dotation de l'année de sortie vient de changer : rechargez la page.");
        }
      }
      if (plan.skippedLineIds.length > 0) {
        await tx.fixedAssetDepreciationLine.updateMany({
          where: { id: { in: plan.skippedLineIds }, fixedAssetId: asset.id, ...DEPRECIATION_LINE_TO_POST_WHERE },
          data: { status: "SKIPPED", journalEntryId: null },
        });
      }

      // Sortie de l'actif : 28 au débit (cumul), 675 au débit (VNC), 2 au
      // crédit (valeur brute).
      const exitEntry = await tx.journalEntry.create({
        data: {
          societyId,
          fiscalYearId,
          journalType: "OD",
          entryDate: disposalDate,
          piece: `SORTIE-${asset.name}`,
          label: `${data.reason === "SALE" ? "Cession" : "Mise au rebut"} - sortie de l'actif ${asset.name}`,
          reference: asset.id,
          status: "BROUILLON",
          lines: {
            create: balancedLines(
              buildDisposalExitLines({
                plan,
                assetAccountId: asset.assetAccountId,
                depreciationAccountId: asset.depreciationAccountId,
                netBookValueAccountId: netBookValueAccountId ?? "",
                assetName: asset.name,
              })
            ),
          },
        },
        select: { id: true },
      });
      createdIds.push(exitEntry.id);

      // Produit de cession : 462 au débit, 775 au crédit (l'encaissement
      // soldera la créance par le rapprochement bancaire).
      let saleEntryId: string | null = null;
      if (plan.priceCents != null && saleAccounts) {
        const saleEntry = await tx.journalEntry.create({
          data: {
            societyId,
            fiscalYearId,
            journalType: "OD",
            entryDate: disposalDate,
            piece: `CESSION-${asset.name}`,
            label: `Produit de cession - ${asset.name}`,
            reference: asset.id,
            status: "BROUILLON",
            lines: {
              create: balancedLines(
                buildDisposalSaleLines({
                  priceCents: plan.priceCents,
                  receivableAccountId: saleAccounts.receivable,
                  proceedsAccountId: saleAccounts.proceeds,
                  assetName: asset.name,
                })
              ),
            },
          },
          select: { id: true },
        });
        saleEntryId = saleEntry.id;
        createdIds.push(saleEntry.id);
      }

      // Écriture conditionnelle : seule une immobilisation en service ou
      // amortie, sans sortie, passe « sortie ».
      const disposed = await tx.fixedAsset.updateMany({
        where: {
          id: asset.id,
          societyId,
          status: { in: ["ACTIVE", "FULLY_DEPRECIATED"] },
          disposalDate: null,
        },
        data: {
          status: "DISPOSED",
          disposalDate,
          disposalReason: data.reason,
          disposalPrice: plan.priceCents != null ? plan.priceCents / 100 : null,
          disposalComment: data.comment?.trim() || null,
          disposalDepreciationEntryId: depreciationEntryId,
          disposalEntryId: exitEntry.id,
          disposalSaleEntryId: saleEntryId,
        },
      });
      if (disposed.count !== 1) throw new FixedAssetDisposalError(ALREADY_DISPOSED);

      return { createdIds, plan };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "FixedAsset",
      entityId: asset.id,
      details: {
        event: "DISPOSE_FIXED_ASSET",
        reason: data.reason,
        disposalDate: disposalDate.toISOString().slice(0, 10),
        salePrice: result.plan.priceCents != null ? result.plan.priceCents / 100 : null,
        complementaryDepreciation: result.plan.complementCents / 100,
        accumulatedDepreciation: result.plan.accumulatedCents / 100,
        netBookValue: result.plan.netBookValueCents / 100,
        journalEntryIds: result.createdIds,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    revalidatePath(`${REVALIDATE_PATH}/${asset.id}`);
    revalidatePath("/comptabilite");
    return { success: true, data: { journalEntryIds: result.createdIds } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof FixedAssetDisposalError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[disposeFixedAsset]", error);
    return { success: false, error: "Erreur lors de l'enregistrement de la sortie" };
  }
}

export async function cancelFixedAssetDisposal(
  societyId: string,
  input: CancelFixedAssetDisposalInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

    const parsed = cancelFixedAssetDisposalSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const asset = await prisma.fixedAsset.findFirst({
      where: { id: parsed.data.fixedAssetId, societyId },
      select: {
        id: true,
        name: true,
        disposalDate: true,
        serviceStartDate: true,
        depreciableBase: true,
        residualValue: true,
        durationMonths: true,
        disposalDepreciationEntryId: true,
        disposalEntryId: true,
        disposalSaleEntryId: true,
      },
    });
    if (!asset) return { success: false, error: "Immobilisation introuvable" };
    if (!asset.disposalDate) {
      return {
        success: false,
        error: "Aucune sortie enregistrée par l'application pour cette immobilisation : rien à annuler.",
      };
    }
    const disposalDate = asset.disposalDate;
    const entryIds = [asset.disposalDepreciationEntryId, asset.disposalEntryId, asset.disposalSaleEntryId]
      .filter((id): id is string => Boolean(id));

    await prisma.$transaction(async (tx) => {
      // 1) et 2) Exercices (FOR SHARE) puis écritures (FOR UPDATE), relues :
      // une écriture validée entre-temps rend la sortie définitive.
      try {
        await lockDraftJournalEntries(tx, societyId, entryIds, "supprimer");
      } catch (error) {
        if (error instanceof JournalEntryNotEditableError) {
          throw new FixedAssetDisposalError(
            `La sortie ne peut plus être annulée : ${error.message.charAt(0).toLowerCase()}${error.message.slice(1)} ` +
              "Une sortie dont une écriture est validée se corrige par une écriture de régularisation."
          );
        }
        throw error;
      }
      // Lignes des écritures : une créance de cession lettrée avec son
      // encaissement n'est pas supprimée.
      await lockEntryLines(tx, entryIds);
      await assertEntriesNotLettered(tx, entryIds);

      // 3) et 4) Dotations puis immobilisation ; la sortie relue doit être
      // celle qui a été lue (une annulation concurrente a déjà tout rétabli).
      const locked = await lockAssetForDisposal(tx, societyId, asset.id);
      if (!locked || !locked.disposalDate) {
        throw new FixedAssetDisposalError("La sortie vient d'être annulée : rechargez la page.");
      }
      const current = await tx.fixedAsset.findFirst({
        where: { id: asset.id, societyId },
        select: { disposalDepreciationEntryId: true, disposalEntryId: true, disposalSaleEntryId: true },
      });
      const currentIds = [current?.disposalDepreciationEntryId, current?.disposalEntryId, current?.disposalSaleEntryId]
        .filter((id): id is string => Boolean(id));
      if (currentIds.join("|") !== entryIds.join("|")) {
        throw new FixedAssetDisposalError("La sortie a changé entre-temps : rechargez la page.");
      }

      // Plan d'origine rétabli à partir de l'année de sortie : dotation
      // ramenée au prorata et dotations abandonnées (SKIPPED). Une dotation
      // comptabilisée avant la sortie, par sa propre écriture, est conservée.
      const disposalYear = disposalDate.getUTCFullYear();
      const restored = restoredLinesAfterDisposal(
        {
          depreciableBase: asset.depreciableBase,
          residualValue: asset.residualValue,
          serviceStartDate: asset.serviceStartDate,
          durationMonths: asset.durationMonths,
        },
        disposalYear
      );
      const lines = (await tx.fixedAssetDepreciationLine.findMany({
        where: { fixedAssetId: asset.id, fiscalYear: { gte: disposalYear } },
        select: { id: true, fiscalYear: true, status: true, journalEntryId: true },
      })) ?? [];
      for (const line of lines) {
        const touched =
          line.status === "SKIPPED" ||
          (asset.disposalDepreciationEntryId != null && line.journalEntryId === asset.disposalDepreciationEntryId);
        const original = restored.get(line.fiscalYear);
        if (!touched || !original) continue;
        await tx.fixedAssetDepreciationLine.update({
          where: { id: line.id },
          data: { ...original, status: "PLANNED", journalEntryId: null },
        });
      }
      const remaining = await tx.fixedAssetDepreciationLine.count({
        where: { fixedAssetId: asset.id, ...DEPRECIATION_LINE_TO_POST_WHERE },
      });

      // Sortie effacée AVANT la suppression des écritures (liens remis à
      // NULL explicitement, pas par la clé étrangère).
      const reverted = await tx.fixedAsset.updateMany({
        where: { id: asset.id, societyId, status: "DISPOSED", disposalDate: { not: null } },
        data: {
          status: remaining > 0 ? "ACTIVE" : "FULLY_DEPRECIATED",
          disposalDate: null,
          disposalReason: null,
          disposalPrice: null,
          disposalComment: null,
          disposalDepreciationEntryId: null,
          disposalEntryId: null,
          disposalSaleEntryId: null,
        },
      });
      if (reverted.count !== 1) throw new FixedAssetDisposalError("La sortie vient d'être annulée : rechargez la page.");

      if (entryIds.length > 0) {
        const deleted = await tx.journalEntry.deleteMany({
          where: { id: { in: entryIds }, societyId, status: "BROUILLON" },
        });
        if (deleted.count !== entryIds.length) {
          throw new FixedAssetDisposalError("Une écriture de la sortie a changé entre-temps : rechargez la page.");
        }
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "FixedAsset",
      entityId: asset.id,
      details: {
        event: "CANCEL_FIXED_ASSET_DISPOSAL",
        disposalDate: disposalDate.toISOString().slice(0, 10),
        deletedJournalEntryIds: entryIds,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    revalidatePath(`${REVALIDATE_PATH}/${asset.id}`);
    revalidatePath("/comptabilite");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof FixedAssetDisposalError) return { success: false, error: error.message };
    if (error instanceof LetteredLineError) {
      return {
        success: false,
        error: `La sortie ne peut pas être annulée : ${error.message} Délettrez d'abord la créance de cession.`,
      };
    }
    console.error("[cancelFixedAssetDisposal]", error);
    return { success: false, error: "Erreur lors de l'annulation de la sortie" };
  }
}
