"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import {
  ClosedFiscalYearError,
  lockSocietyFiscalYearsForWrite,
  NoOpenFiscalYearError,
  requireOpenFiscalYearIdForDate,
} from "@/lib/accounting-period";
import {
  buildLinearDepreciationSchedule,
  closedFiscalYearCreationMessage,
  closedFiscalYearsOfSchedule,
  depreciationEntryDate,
  isServiceStartBeforeAcquisition,
  SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE,
} from "@/lib/fixed-assets";
import {
  DEPRECIATION_LINE_TO_POST_WHERE,
  fixedAssetForeignKeyMessage,
  isFixedAssetExited,
  supplierInvoiceAllocationError,
  supplierInvoiceImmobilizedCents,
} from "@/lib/fixed-asset-depreciation";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { balancedLines, JournalBalanceError } from "@/lib/journal-balance";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  createFixedAssetSchema,
  postFixedAssetDepreciationSchema,
  type CreateFixedAssetInput,
  type PostFixedAssetDepreciationInput,
} from "@/validations/fixed-asset";

const REVALIDATE_PATH = "/comptabilite/immobilisations";

/**
 * Délais de la transaction de création (relecture R17 ; décision du
 * 17/12/2026 « Garder, corriger la doc », relecture R18) : attente d'une
 * connexion 15 s, durée 30 s. La transaction attend le verrou partagé des
 * exercices, qu'une clôture en cours tient en exclusif : cette attente n'est
 * PAS bornée à 30 s, Prisma ne rend la main qu'à la fin de la requête
 * bloquée, c'est-à-dire à la fin de la clôture (une minute au plus, délai de
 * la transaction de clôture). La génération des à-nouveaux et la révision
 * d'un compte, qui prennent aussi l'exercice en exclusif (délai Prisma par
 * défaut, 5 s), la font attendre plus brièvement. Si les 30 s sont alors
 * dépassées (P2028), message clair, rien n'est créé.
 */
const CREATE_FIXED_ASSET_TRANSACTION_OPTIONS = { maxWait: 15_000, timeout: 30_000 } as const;
const CREATE_FIXED_ASSET_TIMEOUT_MESSAGE =
  "La création a attendu trop longtemps la fin d'une autre opération comptable (par exemple une clôture d'exercice en cours). Rien n'a été créé : réessayez dans quelques instants.";

function roundCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

const ACQUISITION_ENTRY_MISMATCH =
  "L'écriture d'achat indiquée n'est pas celle de la facture fournisseur : rechargez la page";

/** Facture fournisseur déjà affectée à d'autres plans (A364). */
class SupplierInvoiceAllocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupplierInvoiceAllocationError";
  }
}

/** Création refusée : une dotation du plan tomberait dans un exercice clos (décision du 17/12/2026). */
class FixedAssetClosedFiscalYearError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixedAssetClosedFiscalYearError";
  }
}

/** Immobilisation sortie (cédée, mise au rebut, archivée) : plus de dotation (A366). */
class FixedAssetExitedError extends Error {
  constructor() {
    super(
      "Cette immobilisation est sortie du patrimoine (cédée, mise au rebut ou archivée) : aucune dotation ne peut plus être générée. Les dotations jusqu'à la date de sortie se régularisent avec l'expert-comptable."
    );
    this.name = "FixedAssetExitedError";
  }
}

/** Dotation déjà comptabilisée par une autre demande simultanée (A119). */
class DepreciationAlreadyPostedError extends Error {
  constructor() {
    super("Cette dotation vient d'être comptabilisée par ailleurs : actualisez la page");
    this.name = "DepreciationAlreadyPostedError";
  }
}

async function validateFixedAssetAccounts(
  societyId: string,
  assetAccountId: string,
  depreciationAccountId: string,
  expenseAccountId: string
): Promise<string | null> {
  const accounts = await prisma.accountingAccount.findMany({
    where: {
      societyId,
      id: { in: [assetAccountId, depreciationAccountId, expenseAccountId] },
      isActive: true,
    },
    select: { id: true, code: true, type: true },
  });

  const byId = new Map(accounts.map((account) => [account.id, account]));
  const assetAccount = byId.get(assetAccountId);
  const depreciationAccount = byId.get(depreciationAccountId);
  const expenseAccount = byId.get(expenseAccountId);

  if (!assetAccount || assetAccount.type !== "2" || assetAccount.code.startsWith("28")) {
    return "Le compte d'immobilisation doit être un compte actif de classe 2 hors amortissements";
  }
  if (!depreciationAccount || depreciationAccount.type !== "2" || !depreciationAccount.code.startsWith("28")) {
    return "Le compte d'amortissement doit être un compte 28";
  }
  if (!expenseAccount || expenseAccount.type !== "6" || !expenseAccount.code.startsWith("681")) {
    return "Le compte de dotation doit être un compte 681";
  }
  return null;
}

export async function createFixedAsset(
  societyId: string,
  input: CreateFixedAssetInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = createFixedAssetSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }
    const data = parsed.data;

    const [building, supplierInvoice, accountError] = await Promise.all([
      prisma.building.findFirst({
        where: { id: data.buildingId, societyId },
        select: { id: true },
      }),
      data.supplierInvoiceId
        ? prisma.supplierInvoice.findFirst({
            where: { id: data.supplierInvoiceId, societyId },
            select: {
              id: true,
              buildingId: true,
              journalEntryId: true,
              accountingAccount: { select: { type: true } },
            },
          })
        : Promise.resolve(null),
      validateFixedAssetAccounts(
        societyId,
        data.assetAccountId,
        data.depreciationAccountId,
        data.expenseAccountId
      ),
    ]);

    if (!building) return { success: false, error: "Immeuble introuvable" };
    if (accountError) return { success: false, error: accountError };
    if (data.supplierInvoiceId && !supplierInvoice) {
      return { success: false, error: "Facture fournisseur introuvable" };
    }
    // Écriture d'achat fournie par le client : elle doit appartenir à la
    // société (anti-IDOR, relecture A364).
    if (data.acquisitionJournalEntryId) {
      const acquisitionEntry = await prisma.journalEntry.findFirst({
        where: { id: data.acquisitionJournalEntryId, societyId },
        select: { id: true },
      });
      if (!acquisitionEntry) return { success: false, error: "Écriture d'achat introuvable" };
    }
    if (supplierInvoice) {
      if (supplierInvoice.buildingId && supplierInvoice.buildingId !== data.buildingId) {
        return { success: false, error: "La facture fournisseur est rattachée à un autre immeuble" };
      }
      if (supplierInvoice.accountingAccount?.type !== "2") {
        return { success: false, error: "La facture fournisseur doit être comptabilisée en classe 2" };
      }
    }

    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: data.depreciableBase,
      residualValue: data.residualValue,
      serviceStartDate: data.serviceStartDate,
      durationMonths: data.durationMonths,
    });
    if (schedule.length === 0) {
      return { success: false, error: "Impossible de générer un plan d'amortissement avec ces paramètres" };
    }

    const requestedCents = Math.round(roundCents(data.depreciableBase) * 100);
    // Facture fournie : l'écriture d'achat est CELLE DE LA FACTURE, relue sous
    // son verrou ; une autre valeur envoyée par le client est refusée
    // (relecture m1 : elle l'emportait et ouvrait un second plafond, d'où
    // 24 000 € de dotations pour un achat de 12 000 €).
    if (
      supplierInvoice &&
      data.acquisitionJournalEntryId &&
      data.acquisitionJournalEntryId !== supplierInvoice.journalEntryId
    ) {
      return { success: false, error: ACQUISITION_ENTRY_MISMATCH };
    }
    // Création et contrôle d'affectation dans UNE transaction (A364) : verrou
    // de la facture (FOR UPDATE), puis verrou consultatif de l'écriture d'achat
    // (une immobilisation créée sans facture mais sur la même écriture est
    // aussi comptée). Deux créations simultanées sont sérialisées, la seconde
    // voit la première. Le verrou consultatif ne gêne ni la clôture ni la
    // suppression de l'écriture (aucun verrou de ligne sur JournalEntry).
    const asset = await prisma.$transaction(async (tx) => {
      // Décision du 17/12/2026 « Refuser la création » : aucune dotation du
      // plan ne doit tomber dans un exercice clos (elle ne serait jamais
      // passée, et la clôture ne la réclamerait plus). Verrou PARTAGÉ des
      // exercices de la société pris EN PREMIER (ordre comptable : exercices,
      // puis écritures, puis lignes ; jamais Society) : une clôture en cours
      // (FOR UPDATE) fait attendre la création, qui relit ensuite l'état des
      // exercices et refuse ; une création en cours fait attendre la clôture,
      // qui voit alors ses dotations (point bloquant).
      await lockSocietyFiscalYearsForWrite(tx, societyId);
      const fiscalYears = (await tx.fiscalYear.findMany({
        where: { societyId },
        select: { year: true, startDate: true, endDate: true, isClosed: true },
      })) ?? [];
      const closedYears = closedFiscalYearsOfSchedule(schedule, fiscalYears);
      if (closedYears.length > 0) {
        throw new FixedAssetClosedFiscalYearError(closedFiscalYearCreationMessage(closedYears));
      }

      let acquisitionJournalEntryId: string | null = data.acquisitionJournalEntryId ?? null;
      let invoice: {
        amountHT: number | null;
        amountVAT: number | null;
        amountTTC: number | null;
        journalEntryId: string | null;
        accountingAccountId: string | null;
      } | null = null;
      if (supplierInvoice) {
        await tx.$queryRaw`
          SELECT "id" FROM "SupplierInvoice"
          WHERE "id" = ${supplierInvoice.id} AND "societyId" = ${societyId}
          FOR UPDATE`;
        invoice = await tx.supplierInvoice.findFirst({
          where: { id: supplierInvoice.id, societyId },
          select: {
            amountHT: true,
            amountVAT: true,
            amountTTC: true,
            journalEntryId: true,
            accountingAccountId: true,
          },
        });
        if (!invoice) throw new SupplierInvoiceAllocationError("Facture fournisseur introuvable");
        if (data.acquisitionJournalEntryId && data.acquisitionJournalEntryId !== invoice.journalEntryId) {
          throw new SupplierInvoiceAllocationError(ACQUISITION_ENTRY_MISMATCH);
        }
        acquisitionJournalEntryId = invoice.journalEntryId ?? null;
      }
      if (acquisitionJournalEntryId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fixed-asset-acquisition:${acquisitionJournalEntryId}`}))`;
      }
      if (invoice || acquisitionJournalEntryId) {
        // Plans déjà liés. Avec facture : ceux de la facture ou de son
        // écriture. Sans facture (relecture m2) : seuls les plans de
        // l'écriture sur le MÊME compte d'immobilisation, comme le montant
        // immobilisé ci-dessous (213100 = 8 000 € et 213500 = 4 000 € : le
        // plan de 4 000 € sur 213500 n'est plus refusé à tort).
        const linkedAssets = (await tx.fixedAsset.findMany({
          where: {
            societyId,
            OR: invoice
              ? [
                  { supplierInvoiceId: supplierInvoice!.id },
                  ...(acquisitionJournalEntryId ? [{ acquisitionJournalEntryId }] : []),
                ]
              : [{ acquisitionJournalEntryId, assetAccountId: data.assetAccountId }],
          },
          select: { depreciableBase: true },
        })) ?? [];

        let immobilizedCents: number | null;
        if (invoice) {
          const society = await tx.society.findUnique({ where: { id: societyId }, select: { vatRegime: true } });
          let purchaseDebit: number | null = null;
          if (invoice.journalEntryId && invoice.accountingAccountId) {
            const purchaseLines = (await tx.journalEntryLine.findMany({
              where: { journalEntryId: invoice.journalEntryId, accountId: invoice.accountingAccountId },
              select: { debit: true, credit: true },
            })) ?? [];
            if (purchaseLines.length > 0) {
              purchaseDebit = purchaseLines.reduce((sum, line) => sum + line.debit - line.credit, 0);
            }
          }
          immobilizedCents = supplierInvoiceImmobilizedCents({
            purchaseDebit,
            amountHT: invoice.amountHT,
            amountVAT: invoice.amountVAT,
            amountTTC: invoice.amountTTC,
            vatFranchise: society?.vatRegime === "FRANCHISE",
          });
        } else {
          // Écriture d'achat sans facture : montant immobilisé = débit net du
          // compte d'immobilisation dans cette écriture ; inconnu = un seul plan.
          const entryLines = (await tx.journalEntryLine.findMany({
            where: { journalEntryId: acquisitionJournalEntryId!, accountId: data.assetAccountId },
            select: { debit: true, credit: true },
          })) ?? [];
          const netCents = entryLines.reduce(
            (sum, line) => sum + Math.round(line.debit * 100) - Math.round(line.credit * 100),
            0
          );
          immobilizedCents = netCents > 0 ? netCents : null;
        }

        const allocationError = supplierInvoiceAllocationError({
          immobilizedCents,
          allocatedCents: linkedAssets.reduce((sum, item) => sum + Math.round(item.depreciableBase * 100), 0),
          allocatedCount: linkedAssets.length,
          requestedCents,
          source: invoice ? "facture" : "ecriture",
        });
        if (allocationError) throw new SupplierInvoiceAllocationError(allocationError);
      }

      return tx.fixedAsset.create({
        data: {
          societyId,
          name: data.name,
          description: data.description || null,
          category: data.category,
          buildingId: data.buildingId,
          supplierInvoiceId: data.supplierInvoiceId ?? null,
          acquisitionJournalEntryId,
          assetAccountId: data.assetAccountId,
          depreciationAccountId: data.depreciationAccountId,
          expenseAccountId: data.expenseAccountId,
          acquisitionDate: data.acquisitionDate,
          serviceStartDate: data.serviceStartDate,
          depreciableBase: roundCents(data.depreciableBase),
          residualValue: roundCents(data.residualValue),
          durationMonths: data.durationMonths,
          depreciationLines: {
            create: schedule.map((line) => ({
              fiscalYear: line.fiscalYear,
              periodStart: line.periodStart,
              periodEnd: line.periodEnd,
              amount: line.amount,
              accumulatedAmount: line.accumulatedAmount,
              netBookValue: line.netBookValue,
            })),
          },
        },
        select: { id: true },
      });
    }, CREATE_FIXED_ASSET_TRANSACTION_OPTIONS);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "FixedAsset",
      entityId: asset.id,
      details: {
        name: data.name,
        category: data.category,
        durationMonths: data.durationMonths,
        depreciableBase: data.depreciableBase,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    revalidatePath("/comptabilite");
    return { success: true, data: { id: asset.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof SupplierInvoiceAllocationError) return { success: false, error: error.message };
    if (error instanceof FixedAssetClosedFiscalYearError) return { success: false, error: error.message };
    // Délai de la transaction dépassé (relecture R17).
    if ((error as { code?: unknown } | null)?.code === "P2028") {
      return { success: false, error: CREATE_FIXED_ASSET_TIMEOUT_MESSAGE };
    }
    // Clé étrangère rompue (relecture A364) : facture, immeuble, écriture
    // d'achat ou compte supprimé entre la lecture et la création ; le message
    // nomme l'élément disparu.
    if ((error as { code?: unknown } | null)?.code === "P2003") {
      return { success: false, error: fixedAssetForeignKeyMessage(error) };
    }
    console.error("[createFixedAsset]", error);
    return { success: false, error: "Erreur lors de la création de l'immobilisation" };
  }
}

export async function postFixedAssetDepreciation(
  societyId: string,
  input: PostFixedAssetDepreciationInput
): Promise<ActionResult<{ journalEntryIds: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = postFixedAssetDepreciationSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const asset = await prisma.fixedAsset.findFirst({
      where: { id: parsed.data.fixedAssetId, societyId },
      include: {
        depreciationAccount: { select: { id: true, code: true, label: true } },
        expenseAccount: { select: { id: true, code: true, label: true } },
        // Dotations prévues, et dotations « POSTED » dont l'écriture a été
        // supprimée avant le correctif A118 : elles se régénèrent.
        depreciationLines: {
          where: { fiscalYear: parsed.data.fiscalYear, ...DEPRECIATION_LINE_TO_POST_WHERE },
          orderBy: { periodEnd: "asc" },
        },
      },
    });
    if (!asset) return { success: false, error: "Immobilisation introuvable" };
    if (isFixedAssetExited(asset.status)) throw new FixedAssetExitedError();
    // Audit A554 : plan enregistré avant le contrôle de chronologie, mise en
    // service antérieure à l'acquisition. Ses dotations porteraient sur une
    // période où le bien n'était pas acquis : aucune n'est générée.
    if (isServiceStartBeforeAcquisition(asset)) {
      return { success: false, error: SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE };
    }
    if (asset.depreciationLines.length === 0) {
      return { success: false, error: "Aucune dotation à comptabiliser pour cet exercice" };
    }

    const journalEntryIds = await prisma.$transaction(async (tx) => {
      // Ordre des verrous (règle de la comptabilité, comme la suppression d'une
      // écriture de dotation) : 1) exercices (FOR SHARE), 2) dotations
      // (réservation conditionnelle), 3) immobilisation (FOR UPDATE).
      //
      // 1) Exercice de chaque dotation, résolu avec le client de la
      // transaction AVANT toute réservation. Jour civil de fin de période
      // (A117) : la dotation du 31/12 reste datée du 31/12 quel que soit le
      // fuseau, et l'exercice qui se clôt ce jour-là la couvre. Variante
      // stricte : NoOpenFiscalYearError si aucun exercice ouvert ne couvre la
      // date (catché en bas pour renvoyer un ActionResult explicite).
      const planned: Array<{ line: (typeof asset.depreciationLines)[number]; entryDate: Date; fiscalYearId: string }> = [];
      for (const line of asset.depreciationLines) {
        const entryDate = depreciationEntryDate(line.periodEnd);
        const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, entryDate);
        planned.push({ line, entryDate, fiscalYearId });
      }

      // 2) Réservation conditionnelle de chaque dotation AVANT de créer
      // l'écriture (A119) : deux comptabilisations simultanées ne créent plus
      // deux écritures. La seconde attend le verrou de ligne posé par la
      // première, puis ne trouve plus de dotation à comptabiliser (count = 0)
      // et annule toute sa transaction.
      for (const { line } of planned) {
        const claimed = await tx.fixedAssetDepreciationLine.updateMany({
          where: { id: line.id, ...DEPRECIATION_LINE_TO_POST_WHERE },
          data: { status: "POSTED" },
        });
        if (claimed.count !== 1) throw new DepreciationAlreadyPostedError();
      }

      // 3) Statut relu sous verrou (A366) : une immobilisation sortie entre la
      // lecture et la transaction n'est pas amortie.
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "FixedAsset"
        WHERE "id" = ${asset.id} AND "societyId" = ${societyId}
        FOR UPDATE`;
      if (Array.isArray(locked)) {
        if (locked.length === 0) throw new FixedAssetExitedError();
        if (isFixedAssetExited(locked[0].status)) throw new FixedAssetExitedError();
      }

      const createdIds: string[] = [];
      for (const { line, entryDate, fiscalYearId } of planned) {
        const entry = await tx.journalEntry.create({
          data: {
            societyId,
            fiscalYearId,
            journalType: "OD",
            entryDate,
            piece: `AMORT-${asset.name}-${line.fiscalYear}`,
            label: `Dotation amortissement - ${asset.name}`,
            reference: asset.id,
            status: "BROUILLON",
            lines: {
              create: balancedLines([
                {
                  accountId: asset.expenseAccountId,
                  debit: line.amount,
                  credit: 0,
                  label: `Dotation ${line.fiscalYear} - ${asset.name}`,
                },
                {
                  accountId: asset.depreciationAccountId,
                  debit: 0,
                  credit: line.amount,
                  label: `Amortissement cumulé ${line.fiscalYear} - ${asset.name}`,
                },
              ]),
            },
          },
          select: { id: true },
        });

        await tx.fixedAssetDepreciationLine.update({
          where: { id: line.id },
          data: { status: "POSTED", journalEntryId: entry.id },
        });
        createdIds.push(entry.id);
      }

      // Recompte SOUS le verrou de l'immobilisation (pris plus haut) : une
      // suppression concurrente d'une autre dotation de l'actif
      // (`releaseDepreciationLinesForEntries`) prend ce même verrou avant de
      // repasser l'actif « ACTIVE » ; si elle a fini avant, ce comptage, nouvelle
      // instruction, voit la dotation redevenue « PLANNED ».
      const remaining = await tx.fixedAssetDepreciationLine.count({
        where: { fixedAssetId: asset.id, ...DEPRECIATION_LINE_TO_POST_WHERE },
      });
      if (remaining === 0) {
        // Écriture conditionnelle (A366) : seul un actif en cours
        // d'amortissement passe « amorti » ; un statut de sortie n'est jamais
        // écrasé.
        await tx.fixedAsset.updateMany({
          where: { id: asset.id, societyId, status: "ACTIVE" },
          data: { status: "FULLY_DEPRECIATED" },
        });
      }
      return createdIds;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: journalEntryIds[0] ?? parsed.data.fixedAssetId,
      details: {
        event: "POST_FIXED_ASSET_DEPRECIATION",
        fixedAssetId: asset.id,
        fiscalYear: parsed.data.fiscalYear,
        journalEntryIds,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    revalidatePath("/comptabilite");
    return { success: true, data: { journalEntryIds } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    if (error instanceof DepreciationAlreadyPostedError) return { success: false, error: error.message };
    if (error instanceof FixedAssetExitedError) return { success: false, error: error.message };
    console.error("[postFixedAssetDepreciation]", error);
    return { success: false, error: "Erreur lors de la génération des dotations" };
  }
}
