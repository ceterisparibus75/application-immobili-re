"use server";

import { isPositiveAccountingAmount } from "@/lib/loan-reconciliation-match";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import { verifyDocumentMagicBytes } from "@/lib/document-upload-security";
import { isSocietyStoragePath, storageViewUrl } from "@/lib/society-storage-path";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { assertAccountingAccountInSociety, assertBuildingInSociety } from "@/lib/society-ownership";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  createLoanSchema,
  createLoanFromPdfSchema,
  updateLoanSchema,
  updateAmortizationLineSchema,
  budgetLineSchema,
  addMovementSchema,
  updateMovementSchema,
  generateAmortizationTable,
  addMonthsClamped,
  planAmortizationRegeneration,
  regenerationRefusedMessage,
  type AmortizationInput,
} from "@/actions/loan-shared";
import {
  firstWorsenedAboveCap,
  firstWorsenedNegative,
  negativeBalanceMessage,
  replayMovementBalances,
  type MovementForBalance,
  type ReplayedBalances,
} from "@/lib/loan-movement-balances";

/** Régénération refusée : des échéances payées ou rapprochées changeraient. */
class LoanRegenerationRefusedError extends Error {
  constructor(readonly blockedCount: number) {
    super(regenerationRefusedMessage(blockedCount));
  }
}

/** Échéancier régénéré vide ou incomplet : la transaction est annulée. */
class EmptyScheduleError extends Error {
  constructor() {
    super("L'échéancier régénéré est vide : modification annulée, l'échéancier existant est conservé.");
  }
}

type TxClient = Prisma.TransactionClient;

/**
 * Remplace l'échéancier d'un emprunt dans la transaction fournie.
 * - Le paiement et le rapprochement ne sont repris que pour une échéance
 *   strictement inchangée (même date civile, mêmes montants au centime).
 * - Toute échéance payée ou rapprochée qui changerait fait refuser l'opération
 *   (LoanRegenerationRefusedError) : rien n'est modifié.
 * - Un échéancier ne peut jamais rester vide (EmptyScheduleError).
 */
async function replaceAmortizationSchedule(
  tx: TxClient,
  loanId: string,
  input: AmortizationInput,
): Promise<number> {
  const existingLines = await tx.loanAmortizationLine.findMany({
    where: { loanId },
    select: {
      period: true, dueDate: true,
      principalPayment: true, interestPayment: true, insurancePayment: true, totalPayment: true,
      isPaid: true, paidAt: true,
      principalPaidAt: true, interestPaidAt: true, insurancePaidAt: true,
      principalBankTransactionId: true, interestBankTransactionId: true, insuranceBankTransactionId: true,
    },
  });

  const newLines = generateAmortizationTable(input);
  if (newLines.length === 0) throw new EmptyScheduleError();

  const plan = planAmortizationRegeneration(existingLines, newLines);
  if (plan.blockedPeriods.length > 0) {
    throw new LoanRegenerationRefusedError(plan.blockedPeriods.length);
  }

  await tx.loanAmortizationLine.deleteMany({ where: { loanId } });
  const created = await tx.loanAmortizationLine.createMany({
    data: plan.rows.map((row) => ({ ...row, loanId })),
  });
  if (!created || created.count !== newLines.length) throw new EmptyScheduleError();
  return newLines.length;
}

/** Retourne un message d'erreur si l'immeuble n'appartient pas à la société. */
async function checkLoanBuilding(societyId: string, buildingId: string | null | undefined): Promise<string | null> {
  try {
    await assertBuildingInSociety(societyId, buildingId);
    return null;
  } catch (error) {
    if (error instanceof ForbiddenError) return error.message;
    throw error;
  }
}


export async function createLoanFromPdf(
  societyId: string,
  data: unknown,
  pdfDoc?: { fileName: string; fileUrl: string; storagePath: string; fileSize: number }
) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = createLoanFromPdfSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const d = parsed.data;

    // Anti-IDOR : immeuble de la société, PDF déposé dans l'espace de stockage de la société.
    const ownershipError = await checkLoanBuilding(societyId, d.buildingId);
    if (ownershipError) return { error: ownershipError };
    // Le PDF doit avoir été déposé via /api/storage/signed-upload pour cette société.
    if (pdfDoc && !isSocietyStoragePath(pdfDoc.storagePath, "documents", societyId)) {
      return { error: "Fichier PDF invalide" };
    }
    if (pdfDoc) {
      const file = await downloadSocietyStorageFile(pdfDoc.storagePath, societyId);
      if (!file || file.buffer.length !== pdfDoc.fileSize || !verifyDocumentMagicBytes(file.buffer,"application/pdf"))
        return { error: "Contenu du PDF invalide" };
    }

    const startDate = new Date(d.startDate);
    const endDate = addMonthsClamped(startDate, d.durationMonths);

    // Convertir le tableau extrait du PDF en lignes d'amortissement
    const amortLines = d.schedule.map((line) => ({
      period: line.period,
      dueDate: new Date(line.dueDate),
      principalPayment: line.principal,
      interestPayment: line.interest,
      insurancePayment: line.insurance,
      totalPayment: line.total,
      remainingBalance: line.balance,
    }));

    const loan = await prisma.$transaction(async (tx) => {
      const created = await tx.loan.create({
        data: {
          societyId,
          label: d.label,
          lender: d.lender,
          loanType: d.loanType,
          amount: d.amount,
          interestRate: d.interestRate,
          insuranceRate: d.insuranceRate,
          durationMonths: d.durationMonths,
          startDate,
          endDate,
          buildingId: d.buildingId,
          purchaseValue: d.purchaseValue ?? null,
          notes: d.notes ?? null,
        },
      });
      if (amortLines.length > 0) {
        await tx.loanAmortizationLine.createMany({
          data: amortLines.map((line) => ({ ...line, loanId: created.id })),
        });
      }
      return created;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Loan",
      entityId: loan.id,
      details: { label: d.label, amount: d.amount, lender: d.lender, source: "PDF" },
    });

    if (pdfDoc) {
      await prisma.document.create({
        data: {
          societyId,
          fileName: pdfDoc.fileName,
          fileUrl: storageViewUrl(pdfDoc.storagePath),
          storagePath: pdfDoc.storagePath,
          fileSize: pdfDoc.fileSize,
          mimeType: "application/pdf",
          category: "financier",
          description: "Tableau d'amortissement — " + d.label,
          buildingId: d.buildingId ?? null,
        },
      });
    }

    revalidatePath("/emprunts");
    return { data: loan };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}

export async function createLoan(societyId: string, data: unknown) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = createLoanSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const d = parsed.data;

    // Anti-IDOR : l'immeuble rattaché doit appartenir à la société.
    const ownershipError = await checkLoanBuilding(societyId, d.buildingId);
    if (ownershipError) return { error: ownershipError };
    const startDate = new Date(d.startDate);
    const endDate = addMonthsClamped(startDate, d.durationMonths);

  // Générer le tableau d'amortissement (vide pour COMPTE_COURANT)
  const amortLines = generateAmortizationTable({
    amount: d.amount,
    annualRate: d.interestRate,
    annualInsuranceRate: d.insuranceRate,
    durationMonths: d.durationMonths,
    startDate,
    loanType: d.loanType,
  });

  // Construire les données spécifiques selon le type
  const loanData: Record<string, unknown> = {
    societyId,
    label: d.label,
    lender: d.lender,
    loanType: d.loanType,
    amount: d.amount,
    interestRate: d.interestRate,
    insuranceRate: d.insuranceRate,
    durationMonths: d.durationMonths,
    startDate,
    endDate,
    buildingId: d.buildingId ?? null,
    purchaseValue: d.purchaseValue ?? null,
    notes: d.notes ?? null,
  };

  // Champs spécifiques Obligation
  if (d.loanType === "OBLIGATION") {
    loanData.nominalValue = d.nominalValue ?? null;
    loanData.bondCount = d.bondCount ?? null;
    loanData.couponFrequency = d.couponFrequency ?? null;
    loanData.issuePrice = d.issuePrice ?? null;
  }

  // Champs spécifiques Compte courant
  if (d.loanType === "COMPTE_COURANT") {
    loanData.partnerName = d.partnerName ?? null;
    loanData.partnerShare = d.partnerShare ?? null;
    loanData.maxAmount = d.maxAmount ?? null;
    loanData.conventionDate = d.conventionDate ? new Date(d.conventionDate) : null;
    loanData.currentBalance = d.amount; // Solde initial = montant apporté
  }

    const loan = await prisma.$transaction(async (tx) => {
      const created = await tx.loan.create({
        data: loanData as Parameters<typeof prisma.loan.create>[0]["data"],
      });
      if (amortLines.length > 0) {
        await tx.loanAmortizationLine.createMany({
          data: amortLines.map((line) => ({ ...line, loanId: created.id })),
        });
      }
      if (d.loanType === "COMPTE_COURANT") {
        await tx.loanMovement.create({
          data: {
            loanId: created.id,
            date: startDate,
            type: "APPORT",
            amount: d.amount,
            balanceAfter: d.amount,
            description: "Apport initial",
          },
        });
      }
      return created;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Loan",
      entityId: loan.id,
      details: { label: d.label, amount: d.amount, lender: d.lender },
    });

    revalidatePath("/emprunts");
    return { data: loan };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}


export async function markAmortizationLinePaid(
  societyId: string,
  lineId: string,
  paid: boolean
) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const line = await prisma.loanAmortizationLine.findFirst({
      where: { id: lineId, loan: { societyId } },
    });
    if (!line) return { error: "Ligne introuvable" };

    const linked = line.principalBankTransactionId || line.interestBankTransactionId || line.insuranceBankTransactionId;
    const fullyLinked = linked &&
      (!isPositiveAccountingAmount(line.principalPayment) || line.principalBankTransactionId) &&
      (!isPositiveAccountingAmount(line.interestPayment) || line.interestBankTransactionId) &&
      (!isPositiveAccountingAmount(line.insurancePayment) || line.insuranceBankTransactionId);
    if (fullyLinked) {
      return { error: "Cette échéance est déjà rapprochée en banque. Vérifiez le rapprochement avant de modifier le pointage." };
    }

    const paidAt = new Date();
    await prisma.loanAmortizationLine.update({
      where: {
        id: lineId, loanId: line.loanId, isPaid: line.isPaid,
        AND: {
          principalBankTransactionId: line.principalBankTransactionId,
          interestBankTransactionId: line.interestBankTransactionId,
          insuranceBankTransactionId: line.insuranceBankTransactionId,
          principalPaidAt: line.principalPaidAt,
          interestPaidAt: line.interestPaidAt,
          insurancePaidAt: line.insurancePaidAt,
          principalPayment: line.principalPayment,
          interestPayment: line.interestPayment,
          insurancePayment: line.insurancePayment,
        },
      },
      data: paid
        ? {
            isPaid: true,
            paidAt,
            principalPaidAt: line.principalPaidAt ?? (isPositiveAccountingAmount(line.principalPayment) ? paidAt : null),
            interestPaidAt: line.interestPaidAt ?? (isPositiveAccountingAmount(line.interestPayment) ? paidAt : null),
            insurancePaidAt: line.insurancePaidAt ?? (isPositiveAccountingAmount(line.insurancePayment) ? paidAt : null),
          }
        : {
            isPaid: false,
            paidAt: null,
            principalPaidAt: line.principalBankTransactionId ? line.principalPaidAt : null,
            interestPaidAt: line.interestBankTransactionId ? line.interestPaidAt : null,
            insurancePaidAt: line.insuranceBankTransactionId ? line.insurancePaidAt : null,
          },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "LoanAmortizationLine",
      entityId: lineId,
      details: { loanId: line.loanId, isPaid: paid },
    });

    revalidatePath(`/emprunts/${line.loanId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return { error: "Le pointage a changé. Actualisez l’échéance avant de réessayer." };
    }
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}


export async function updateAmortizationLine(
  societyId: string,
  lineId: string,
  data: unknown
) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = updateAmortizationLineSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const line = await prisma.loanAmortizationLine.findFirst({
      where: { id: lineId, loan: { societyId } },
    });
    if (!line) return { error: "Ligne introuvable" };

    await prisma.loanAmortizationLine.update({
      where: { id: lineId },
      data: parsed.data,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "LoanAmortizationLine",
      entityId: lineId,
      details: { loanId: line.loanId, ...parsed.data },
    });

    revalidatePath(`/emprunts/${line.loanId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}


// ============================================================
// UPDATE LOAN
// ============================================================


export async function updateLoan(societyId: string, loanId: string, data: unknown) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = updateLoanSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const existing = await prisma.loan.findFirst({
      where: { id: loanId, societyId },
      select: {
        id: true, amount: true, interestRate: true, insuranceRate: true,
        durationMonths: true, startDate: true, loanType: true, label: true,
      },
    });
    if (!existing) return { error: "Emprunt introuvable" };

    const d = parsed.data;
    // Même jour ISO que le champ date de la fiche, quelle que soit l’heure importée.
    const requestedStart = new Date(d.startDate);
    if (!Number.isFinite(requestedStart.getTime())) return { error: "Date de début invalide" };
    const dayChanged = requestedStart.toISOString().slice(0, 10) !== existing.startDate.toISOString().slice(0, 10);
    const startDate = dayChanged ? requestedStart : existing.startDate;
    const termChanged = dayChanged || d.durationMonths !== existing.durationMonths;

    const isCC = existing.loanType === "COMPTE_COURANT";
    const needsRegen = !isCC && (
      Math.abs(d.amount - existing.amount) > 0.01 ||
      Math.abs(d.interestRate - existing.interestRate) > 0.0001 ||
      Math.abs(d.insuranceRate - existing.insuranceRate) > 0.0001 ||
      termChanged
    );

    // Mise à jour de l'emprunt et remplacement de l'échéancier : une seule
    // transaction. Un échec de création annule tout (l'ancien échéancier reste).
    const linesCount = await prisma.$transaction(async (tx) => {
      await tx.loan.update({
        where: { id: loanId },
        data: {
          label: d.label,
          lender: d.lender,
          amount: d.amount,
          interestRate: d.interestRate,
          insuranceRate: d.insuranceRate,
          durationMonths: d.durationMonths,
          ...(dayChanged && { startDate }),
          ...(termChanged && { endDate: addMonthsClamped(startDate, d.durationMonths) }),
          purchaseValue: d.purchaseValue ?? null,
          notes: d.notes ?? null,
          partnerName: d.partnerName ?? null,
          partnerShare: d.partnerShare ?? null,
          maxAmount: d.maxAmount ?? null,
          conventionDate: d.conventionDate ? new Date(d.conventionDate) : null,
          nominalValue: d.nominalValue ?? null,
          bondCount: d.bondCount ?? null,
          couponFrequency: d.couponFrequency ?? null,
          issuePrice: d.issuePrice ?? null,
        },
      });

      if (!needsRegen) return null;
      return replaceAmortizationSchedule(tx, loanId, {
        amount: d.amount,
        annualRate: d.interestRate,
        annualInsuranceRate: d.insuranceRate,
        durationMonths: d.durationMonths,
        startDate,
        loanType: existing.loanType as AmortizationInput["loanType"],
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Loan",
      entityId: loanId,
      details: { label: d.label, interestRate: d.interestRate, regenerated: needsRegen, linesCount },
    });

    revalidatePath(`/emprunts/${loanId}`);
    revalidatePath("/emprunts");
    return { success: true, data: { regenerated: needsRegen, linesCount } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    if (error instanceof LoanRegenerationRefusedError || error instanceof EmptyScheduleError) {
      return { error: error.message };
    }
    console.error("[updateLoan]", error);
    return { error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteLoan(societyId: string, loanId: string) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "delete" });

    const loan = await prisma.loan.findFirst({
      where: { id: loanId, societyId },
      select: { id: true, label: true },
    });
    if (!loan) return { error: "Emprunt introuvable" };

    // Suppression en cascade (les lignes d'amortissement sont supprimées automatiquement via onDelete: Cascade)
    await prisma.loan.delete({ where: { id: loanId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Loan",
      entityId: loanId,
      details: { label: loan.label },
    });

    revalidatePath("/emprunts");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}

export async function regenerateAmortizationTable(societyId: string, loanId: string) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

  const loan = await prisma.loan.findFirst({
    where: { id: loanId, societyId },
    select: {
      id: true, amount: true, interestRate: true, insuranceRate: true,
      durationMonths: true, startDate: true, loanType: true, label: true,
    },
  });
  if (!loan) return { error: "Emprunt introuvable" };

  // Échéancier remplacé dans une transaction ; paiements repris seulement
  // pour les échéances inchangées, refus si une échéance payée changerait.
  const linesCount = await prisma.$transaction((tx) =>
    replaceAmortizationSchedule(tx, loanId, {
      amount: loan.amount,
      annualRate: loan.interestRate,
      annualInsuranceRate: loan.insuranceRate,
      durationMonths: loan.durationMonths,
      startDate: new Date(loan.startDate),
      loanType: loan.loanType as AmortizationInput["loanType"],
    }),
  );

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Loan",
      entityId: loanId,
      details: { action: "regenerate_amortization", linesCount },
    });

    revalidatePath(`/emprunts/${loanId}`);
    return { success: true, data: { linesCount } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    if (error instanceof LoanRegenerationRefusedError || error instanceof EmptyScheduleError) {
      return { error: error.message };
    }
    throw error;
  }
}

// ============================================================
// BUDGET / PRÉVISIONNEL
// ============================================================


export async function upsertBudgetLine(societyId: string, data: unknown) {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = budgetLineSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const d = parsed.data;
    await assertAccountingAccountInSociety(societyId, d.accountId);
    const month = d.month ?? null;

    // Prisma ne supporte pas null dans les contraintes uniques composites via upsert
    const existing = await prisma.budgetLine.findFirst({
      where: { societyId, year: d.year, month, accountId: d.accountId },
    });

    let result;
    if (existing) {
      result = await prisma.budgetLine.update({
        where: { id: existing.id },
        data: { budgetAmount: d.budgetAmount, label: d.label ?? null },
      });
    } else {
      result = await prisma.budgetLine.create({
        data: {
          societyId,
          year: d.year,
          month,
          accountId: d.accountId,
          budgetAmount: d.budgetAmount,
          label: d.label ?? null,
        },
      });
    }

    revalidatePath("/comptabilite/previsionnel");
    return { data: result };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { error: "Accès refusé" };
    throw error;
  }
}

// ============================================================
// MOUVEMENTS COMPTE COURANT D'ASSOCIÉ
// ============================================================


/** Opération sur un compte courant refusée (solde négatif, plafond, introuvable). */
class CurrentAccountRefusedError extends Error {}

type LockedCurrentAccount = { id: string; maxAmount: number | null };

/**
 * Verrouille la ligne du compte courant jusqu'à la fin de la transaction
 * (A79) : deux opérations simultanées sur le même compte sont sérialisées, la
 * seconde relit les mouvements après l'écriture de la première.
 */
async function lockCurrentAccount(
  tx: TxClient,
  societyId: string,
  loanId: string,
): Promise<LockedCurrentAccount | null> {
  const rows = await tx.$queryRaw<LockedCurrentAccount[]>`
    SELECT "id", "maxAmount" FROM "Loan"
    WHERE "id" = ${loanId} AND "societyId" = ${societyId} AND "loanType"::text = 'COMPTE_COURANT'
    FOR UPDATE`;
  return rows?.[0] ?? null;
}

const MOVEMENT_BALANCE_SELECT = {
  id: true, date: true, createdAt: true, type: true, amount: true, balanceAfter: true,
} as const;

type StoredMovement = MovementForBalance & { balanceAfter: number };

async function readMovements(tx: TxClient, loanId: string): Promise<StoredMovement[]> {
  return (await tx.loanMovement.findMany({
    where: { loanId },
    select: MOVEMENT_BALANCE_SELECT,
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  })) as StoredMovement[];
}

/**
 * Contrôle puis enregistre les soldes successifs après une opération (A80, A81) :
 * refus si un solde intermédiaire ou final devient négatif, plafond contrôlé
 * pour un apport, puis réécriture des `balanceAfter` modifiés et du solde du
 * compte. Les mouvements de `skipIds` (création, suppression) sont écrits par
 * l'appelant.
 */
async function applyReplay(
  tx: TxClient,
  params: {
    loanId: string;
    stored: StoredMovement[];
    after: MovementForBalance[];
    refusalPrefix: string;
    cap: { maxAmount: number } | null;
    skipIds: Set<string>;
  },
): Promise<ReplayedBalances> {
  const before = replayMovementBalances(params.stored);
  const replay = replayMovementBalances(params.after);

  const negative = firstWorsenedNegative(before, replay);
  if (negative) throw new CurrentAccountRefusedError(negativeBalanceMessage(params.refusalPrefix, negative));

  if (params.cap && firstWorsenedAboveCap(before, replay, params.cap.maxAmount)) {
    throw new CurrentAccountRefusedError(
      `Le plafond de ${params.cap.maxAmount.toLocaleString("fr-FR")} € serait dépassé`,
    );
  }

  const storedBalance = new Map(params.stored.map((m) => [m.id, m.balanceAfter]));
  for (const row of replay.rows) {
    if (params.skipIds.has(row.id)) continue;
    const previous = storedBalance.get(row.id);
    if (previous !== undefined && Math.abs(previous - row.balanceAfter) < 0.005) continue;
    await tx.loanMovement.update({ where: { id: row.id }, data: { balanceAfter: row.balanceAfter } });
  }
  await tx.loan.update({ where: { id: params.loanId }, data: { currentBalance: replay.finalBalance } });
  return replay;
}

function currentAccountErrorResult(error: unknown): { error: string } | null {
  if (error instanceof UnauthenticatedActionError) return { error: "Non authentifié" };
  if (error instanceof ForbiddenError) return { error: "Accès refusé" };
  if (error instanceof CurrentAccountRefusedError) return { error: error.message };
  return null;
}

const NEW_MOVEMENT_ID = "__nouveau-mouvement__";

export async function addLoanMovement(societyId: string, data: unknown) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = addMovementSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }
    const d = parsed.data;
    const date = new Date(d.date);

    // Verrou, relecture, contrôle et écriture dans une seule transaction (A79).
    const { movement, newBalance } = await prisma.$transaction(async (tx) => {
      const loan = await lockCurrentAccount(tx, societyId, d.loanId);
      if (!loan) throw new CurrentAccountRefusedError("Compte courant introuvable");

      const stored = await readMovements(tx, d.loanId);
      const createdAt = new Date();
      const candidate: MovementForBalance = { id: NEW_MOVEMENT_ID, date, createdAt, type: d.type, amount: d.amount };
      const replay = await applyReplay(tx, {
        loanId: d.loanId,
        stored,
        after: [...stored, candidate],
        refusalPrefix: d.type === "RETRAIT" ? "Solde insuffisant pour ce retrait" : "Mouvement refusé",
        cap: d.type === "APPORT" && loan.maxAmount ? { maxAmount: loan.maxAmount } : null,
        skipIds: new Set([NEW_MOVEMENT_ID]),
      });
      const balanceAfter = replay.rows.find((r) => r.id === NEW_MOVEMENT_ID)?.balanceAfter ?? replay.finalBalance;
      const created = await tx.loanMovement.create({
        data: {
          loanId: d.loanId,
          date,
          createdAt,
          type: d.type,
          amount: d.amount,
          balanceAfter,
          description: d.description ?? null,
        },
      });
      return { movement: created, newBalance: replay.finalBalance };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "LoanMovement",
      entityId: movement.id,
      details: { loanId: d.loanId, type: d.type, amount: d.amount, newBalance },
    });

    revalidatePath(`/emprunts/${d.loanId}`);
    return { data: movement };
  } catch (error) {
    const handled = currentAccountErrorResult(error);
    if (handled) return { error: handled.error };
    throw error;
  }
}

/** Modification d'un mouvement : mêmes contrôles que l'ajout (A81). */
export async function updateLoanMovement(societyId: string, movementId: string, data: unknown) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = updateMovementSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.errors.map((e) => e.message).join(", ") };
    }
    const d = parsed.data;

    const target = await prisma.loanMovement.findFirst({
      where: { id: movementId, loan: { societyId } },
      select: { id: true, loanId: true },
    });
    if (!target) return { error: "Mouvement introuvable" };

    const { movement, newBalance } = await prisma.$transaction(async (tx) => {
      const loan = await lockCurrentAccount(tx, societyId, target.loanId);
      if (!loan) throw new CurrentAccountRefusedError("Compte courant introuvable");

      const stored = await readMovements(tx, target.loanId);
      const current = stored.find((m) => m.id === movementId);
      if (!current) throw new CurrentAccountRefusedError("Mouvement introuvable");

      const date = new Date(d.date);
      const replay = await applyReplay(tx, {
        loanId: target.loanId,
        stored,
        after: stored.map((m) => (m.id === movementId ? { ...m, date, type: d.type, amount: d.amount } : m)),
        refusalPrefix: "Modification refusée",
        cap: d.type === "APPORT" && loan.maxAmount ? { maxAmount: loan.maxAmount } : null,
        skipIds: new Set([movementId]),
      });
      const balanceAfter = replay.rows.find((r) => r.id === movementId)?.balanceAfter ?? replay.finalBalance;
      const updated = await tx.loanMovement.update({
        where: { id: movementId },
        data: { date, type: d.type, amount: d.amount, balanceAfter, description: d.description ?? null },
      });
      return { movement: updated, newBalance: replay.finalBalance };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "LoanMovement",
      entityId: movementId,
      details: { loanId: target.loanId, type: d.type, amount: d.amount, newBalance },
    });

    revalidatePath(`/emprunts/${target.loanId}`);
    return { data: movement };
  } catch (error) {
    const handled = currentAccountErrorResult(error);
    if (handled) return { error: handled.error };
    throw error;
  }
}

export async function deleteLoanMovement(societyId: string, movementId: string) {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "delete" });

    const movement = await prisma.loanMovement.findFirst({
      where: { id: movementId, loan: { societyId } },
      select: { id: true, loanId: true, type: true, amount: true },
    });
    if (!movement) return { error: "Mouvement introuvable" };

    // Soldes rejoués sans le mouvement supprimé, sous verrou (A79-A81).
    await prisma.$transaction(async (tx) => {
      const loan = await lockCurrentAccount(tx, societyId, movement.loanId);
      if (!loan) throw new CurrentAccountRefusedError("Compte courant introuvable");

      const stored = await readMovements(tx, movement.loanId);
      if (!stored.some((m) => m.id === movementId)) throw new CurrentAccountRefusedError("Mouvement introuvable");

      await applyReplay(tx, {
        loanId: movement.loanId,
        stored,
        after: stored.filter((m) => m.id !== movementId),
        refusalPrefix: "Suppression refusée",
        cap: null,
        skipIds: new Set([movementId]),
      });
      await tx.loanMovement.delete({ where: { id: movementId } });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "LoanMovement",
      entityId: movementId,
      details: { loanId: movement.loanId, type: movement.type, amount: movement.amount },
    });

    revalidatePath(`/emprunts/${movement.loanId}`);
    return { success: true };
  } catch (error) {
    const handled = currentAccountErrorResult(error);
    if (handled) return { error: handled.error };
    throw error;
  }
}
