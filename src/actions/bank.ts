"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { encrypt, decrypt } from "@/lib/encryption";
import {
  createBankAccountSchema,
  updateBankAccountSchema,
  createBankTransactionSchema,
  type CreateBankAccountInput,
  type UpdateBankAccountInput,
  type CreateBankTransactionInput,
} from "@/validations/bank";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { applyAutoTag } from "@/lib/transaction-auto-tag";
import {
  classifyStatementRows,
  parseStatementDate,
  toDateKey,
  type StatementImportRow,
} from "@/lib/bank-statement-import";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

// ─── Comptes bancaires ────────────────────────────────────────────────────────

function normalizeBankNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function getDefaultTransactionDateFrom(): Date {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return date;
}

function buildBankTransactionDateFilter(filters?: {
  dateFrom?: string;
  dateTo?: string;
  period?: string;
  month?: string;
}) {
  if (filters?.dateFrom || filters?.dateTo) {
    return {
      ...(filters.dateFrom ? { gte: new Date(filters.dateFrom) } : {}),
      ...(filters.dateTo ? { lte: new Date(filters.dateTo + "T23:59:59") } : {}),
    };
  }

  const monthMatch = filters?.period === "month" && filters.month?.match(/^(\d{4})-(\d{2})$/);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const monthIndex = Number(monthMatch[2]) - 1;
    return {
      gte: new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0)),
      lte: new Date(Date.UTC(year, monthIndex + 1, 0, 23, 59, 59, 999)),
    };
  }

  return { gte: getDefaultTransactionDateFrom() };
}

export async function createBankAccount(
  societyId: string,
  input: CreateBankAccountInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = createBankAccountSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const ibanEncrypted = encrypt(parsed.data.iban);

    const account = await prisma.bankAccount.create({
      data: {
        societyId,
        bankName: parsed.data.bankName,
        accountName: parsed.data.accountName,
        ibanEncrypted,
        initialBalance: parsed.data.initialBalance,
        currentBalance: parsed.data.initialBalance,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankAccount",
      entityId: account.id,
      details: { bankName: parsed.data.bankName, accountName: parsed.data.accountName },
    });

    revalidatePath("/banque");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: account.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createBankAccount]", error);
    return { success: false, error: "Erreur lors de la création du compte" };
  }
}

export async function updateBankAccount(
  societyId: string,
  input: UpdateBankAccountInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = updateBankAccountSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    const existing = await prisma.bankAccount.findFirst({
      where: { id, societyId },
    });
    if (!existing) return { success: false, error: "Compte introuvable" };

    // Archiver / réactiver un compte relève du GESTIONNAIRE (comme
    // archiveBankAccount et setBankAccountActive) : un COMPTABLE ne peut pas
    // contourner cette règle en passant isActive ici.
    if (data.isActive !== undefined && data.isActive !== existing.isActive) {
      await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });
    }

    await prisma.bankAccount.update({ where: { id: existing.id }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath("/banque");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateBankAccount]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

/**
 * Archive un compte bancaire (soft-delete via isActive=false).
 * Les transactions historiques, rapprochements et écritures comptables
 * restent accessibles ; le compte disparaît des listes actives,
 * du cron de sync, des sélecteurs. Opération réversible via setBankAccountActive.
 */
export async function archiveBankAccount(
  societyId: string,
  bankAccountId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const existing = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
    });
    if (!existing) return { success: false, error: "Compte introuvable" };
    if (!existing.isActive) {
      return { success: false, error: "Ce compte est déjà archivé" };
    }

    await prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { isActive: false },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: { event: "archived", bankName: existing.bankName, accountName: existing.accountName },
    });

    revalidatePath("/banque");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[archiveBankAccount]", error);
    return { success: false, error: "Erreur lors de l'archivage" };
  }
}

/**
 * Supprime définitivement un compte bancaire ET toutes ses transactions
 * (cascade Prisma). Les SupplierInvoice.bankAccountId passent à NULL
 * (SetNull dans le schéma) — l'historique de facturation fournisseur reste.
 *
 * REFUSE si des écritures comptables (JournalEntry) référencent encore
 * des transactions de ce compte, pour ne pas trouer le grand livre.
 * L'utilisateur doit d'abord passer par l'archivage, ou défaire les
 * écritures manuellement.
 */
export async function deleteBankAccount(
  societyId: string,
  bankAccountId: string
): Promise<ActionResult<{ transactionsDeleted: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "delete" });

    const existing = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
    });
    if (!existing) return { success: false, error: "Compte introuvable" };

    const journalLinkCount = await prisma.bankTransaction.count({
      where: { bankAccountId, journalEntryId: { not: null } },
    });
    if (journalLinkCount > 0) {
      return {
        success: false,
        error: `Suppression refusée : ${journalLinkCount} transaction${journalLinkCount > 1 ? "s" : ""} de ce compte sont liées à des écritures comptables. Archivez le compte à la place, ou défaites les écritures d'abord.`,
      };
    }

    const txCount = await prisma.bankTransaction.count({ where: { bankAccountId } });

    await prisma.bankAccount.delete({ where: { id: bankAccountId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: {
        bankName: existing.bankName,
        accountName: existing.accountName,
        transactionsDeleted: txCount,
      },
    });

    revalidatePath("/banque");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { transactionsDeleted: txCount } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteBankAccount]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

/**
 * Réactive un compte précédemment archivé (isActive=true).
 */
export async function setBankAccountActive(
  societyId: string,
  bankAccountId: string,
  isActive: boolean
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const existing = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
    });
    if (!existing) return { success: false, error: "Compte introuvable" };

    await prisma.bankAccount.update({ where: { id: bankAccountId }, data: { isActive } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: { event: isActive ? "reactivated" : "archived" },
    });

    revalidatePath("/banque");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[setBankAccountActive]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function getBankAccounts(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" });
  if (!context) return [];

  const accounts = await prisma.bankAccount.findMany({
    where: { societyId },
    include: {
      _count: { select: { transactions: true } },
    },
    orderBy: { accountName: "asc" },
  });

  // Déchiffrer les IBAN pour l'affichage (masqués). Le chiffré n'est jamais renvoyé
  // au navigateur (revue de sécurité du 20/12/2026).
  return accounts.map(({ ibanEncrypted, ...account }) => {
    return {
      ...account,
      initialBalance: normalizeBankNumber(account.initialBalance),
      currentBalance: normalizeBankNumber(account.currentBalance),
      ibanMasked: maskedBankIban(ibanEncrypted),
    };
  });
}

/** IBAN masqué (« FR76 **** **** 0189 ») ; « **** » s'il est illisible. */
function maskedBankIban(ibanEncrypted: string): string {
  try {
    const iban = decrypt(ibanEncrypted);
    return iban.slice(0, 4) + " **** **** " + iban.slice(-4);
  } catch {
    return "****";
  }
}

export async function getBankAccountById(
  societyId: string,
  accountId: string,
  filters?: { dateFrom?: string; dateTo?: string; category?: string; direction?: string; period?: string; month?: string }
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" });
  if (!context) return null;

  const transactionDate = buildBankTransactionDateFilter(filters);

  const [account, unreconciledCount] = await Promise.all([
    prisma.bankAccount.findFirst({
      where: { id: accountId, societyId },
      include: {
        transactions: {
          where: {
            transactionDate,
            ...(filters?.category && { category: filters.category }),
            ...(filters?.direction === "credit" && { amount: { gt: 0 } }),
            ...(filters?.direction === "debit" && { amount: { lt: 0 } }),
          },
          orderBy: { transactionDate: "desc" },
          take: 250,
          select: {
            id: true,
            transactionDate: true,
            amount: true,
            label: true,
            reference: true,
            category: true,
            isReconciled: true,
          },
        },
        connection: {
          select: { id: true, institutionName: true, status: true, provider: true, expiresAt: true },
        },
        _count: { select: { transactions: true } },
      },
    }),
    prisma.bankTransaction.count({
      where: { bankAccountId: accountId, isReconciled: false },
    }),
  ]);

  if (!account) return null;

  const { ibanEncrypted, ...accountWithoutIban } = account;
  const ibanMasked = maskedBankIban(ibanEncrypted);

  return {
    ...accountWithoutIban,
    initialBalance: normalizeBankNumber(account.initialBalance),
    currentBalance: normalizeBankNumber(account.currentBalance),
    transactions: account.transactions.map((transaction) => ({
      ...transaction,
      amount: normalizeBankNumber(transaction.amount),
      isReconciled: transaction.isReconciled === true,
    })),
    ibanMasked,
    unreconciledCount,
  };
}

export async function getBankAccountSummaryById(societyId: string, accountId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" });
  if (!context) return null;

  return prisma.bankAccount.findFirst({
    where: { id: accountId, societyId },
    select: {
      id: true,
      bankName: true,
      accountName: true,
    },
  });
}

// ─── Transactions ─────────────────────────────────────────────────────────────

export async function createBankTransaction(
  societyId: string,
  input: CreateBankTransactionInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = createBankTransactionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const account = await prisma.bankAccount.findFirst({
      where: { id: parsed.data.bankAccountId, societyId },
    });
    if (!account) return { success: false, error: "Compte introuvable" };

    // Auto-tag : si pas de catégorie fournie, tenter la catégorisation automatique
    const category = parsed.data.category ?? await applyAutoTag(societyId, parsed.data.label);

    const transaction = await prisma.bankTransaction.create({
      data: {
        bankAccountId: parsed.data.bankAccountId,
        transactionDate: new Date(parsed.data.transactionDate),
        amount: parsed.data.amount,
        label: parsed.data.label,
        reference: parsed.data.reference ?? null,
        category,
      },
    });

    // Mettre à jour le solde
    await prisma.bankAccount.update({
      where: { id: parsed.data.bankAccountId },
      data: { currentBalance: { increment: parsed.data.amount } },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankTransaction",
      entityId: transaction.id,
      details: { amount: parsed.data.amount, label: parsed.data.label },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${parsed.data.bankAccountId}`);
    revalidatePath("/cashflow");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: transaction.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createBankTransaction]", error);
    return { success: false, error: "Erreur lors de la création de la transaction" };
  }
}

// ─── Recalculer le solde d'un compte ─────────────────────────────────────────

export async function recalculateBankBalance(
  societyId: string,
  bankAccountId: string
): Promise<ActionResult<{ newBalance: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const account = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
      select: { id: true, initialBalance: true, currentBalance: true },
    });
    if (!account) return { success: false, error: "Compte introuvable" };

    const txAgg = await prisma.bankTransaction.aggregate({
      where: { bankAccountId },
      _sum: { amount: true },
    });

    const newBalance = account.initialBalance + (txAgg._sum.amount ?? 0);

    await prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { currentBalance: newBalance },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: { action: "recalculate_balance", oldBalance: account.currentBalance, newBalance },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${bankAccountId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { newBalance } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[recalculateBankBalance]", error);
    return { success: false, error: "Erreur lors du recalcul du solde" };
  }
}

// ─── Corriger manuellement le solde d'un compte ─────────────────────────────

export async function correctBankBalance(
  societyId: string,
  bankAccountId: string,
  correctBalance: number
): Promise<ActionResult<{ newBalance: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "write" });

    const account = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
      select: { id: true, initialBalance: true, currentBalance: true },
    });
    if (!account) return { success: false, error: "Compte introuvable" };

    // Ajuster initialBalance pour que initialBalance + sum(transactions) = correctBalance
    const txAgg = await prisma.bankTransaction.aggregate({
      where: { bankAccountId },
      _sum: { amount: true },
    });
    const txSum = txAgg._sum.amount ?? 0;
    const newInitialBalance = correctBalance - txSum;

    await prisma.bankAccount.update({
      where: { id: bankAccountId },
      data: { initialBalance: newInitialBalance, currentBalance: correctBalance },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: {
        action: "correct_balance",
        oldBalance: account.currentBalance,
        newBalance: correctBalance,
        oldInitialBalance: account.initialBalance,
        newInitialBalance,
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${bankAccountId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { newBalance: correctBalance } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[correctBankBalance]", error);
    return { success: false, error: "Erreur lors de la correction du solde" };
  }
}

// ─── Import de relevé bancaire (CSV/XLSX/PDF) ───────────────────────────────

export type ImportRow = StatementImportRow;

/** Ligne rejetée (date inexistante, montant illisible…) ou ignorée (ligne vide, total) : numéro et raison en français. */
export type ImportRejectedRow = { line: number; reason: string };

/** Ligne importée mais proche d'une opération existante (±1 jour) : à vérifier. */
export type ImportPossibleDuplicate = {
  line: number;
  transactionDate: string;
  amount: number;
  label: string;
};

export type ImportBankStatementResult = {
  /** Nombre de lignes du fichier reçues (= imported + skipped + ignored + duplicates, A237). */
  totalRows: number;
  imported: number;
  /** Lignes rejetées avec un motif (date, libellé ou montant absent, illisible ou nul). */
  skipped: number;
  /** Lignes ignorées explicitement : vides, ou de total / de solde sans date. */
  ignored: number;
  duplicates: number;
  /** Lignes invalides, avec leur numéro (100 premières). */
  rejected: ImportRejectedRow[];
  /** Lignes ignorées, avec leur numéro et leur motif (100 premières). */
  ignoredRows: ImportRejectedRow[];
  /** Lignes importées signalées « doublon possible » (100 premières). */
  possibleDuplicates: ImportPossibleDuplicate[];
  /** Nombre total de doublons possibles (la liste est tronquée à 100). */
  possibleDuplicateCount: number;
};

/** Taille d'un lot d'insertion : chaque lot et le solde sont écrits dans une même transaction. */
const IMPORT_BATCH_SIZE = 200;
const MAX_LISTED = 100;

/**
 * Importe un relevé bancaire en masse.
 *
 * Chaque ligne reçue a un sort (A237) : importée, rejetée avec son motif,
 * ignorée explicitement (ligne vide ou de total sans date) ou doublon ; le
 * résultat donne les quatre totaux, dont la somme vaut `totalRows`.
 *
 * Doublons (classement : `classifyStatementRows`, `src/lib/bank-statement-import.ts`) :
 * 1. référence déjà connue du compte (`externalId`, toutes dates) → écartée ;
 * 2. même jour + même montant + même libellé normalisé → écartée, sauf si les
 *    deux opérations ont des références différentes (jamais des doublons) ;
 * 3. même montant + même libellé à ±1 jour → **importée** et signalée
 *    « doublon possible » (la tolérance de date ne rejette jamais en silence).
 *
 * Solde : chaque lot d'opérations est inséré dans une `prisma.$transaction`
 * qui met aussi le solde à jour — pas d'opération écrite sans son solde.
 * - Compte saisi à la main ou par relevés : `currentBalance` est **recalculé**
 *   (`initialBalance + somme des opérations`, comme `recalculateBankBalance`).
 *   Le recalcul est idempotent : la reprise d'un import interrompu (lignes
 *   déjà écrites reconnues comme doublons) donne le même solde qu'un import
 *   d'une traite, et corrige au passage un ancien solde désaccordé.
 * - Compte relié à la banque (Powens, Qonto) : le solde vient de la banque et
 *   peut légitimement différer de la somme des opérations (historique partiel) ;
 *   il est **incrémenté** du montant du lot, dans la même transaction.
 */
export async function importBankStatement(
  societyId: string,
  bankAccountId: string,
  rows: ImportRow[]
): Promise<ActionResult<ImportBankStatementResult>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    if (rows.length === 0) return { success: false, error: "Aucune ligne à importer" };
    if (rows.length > 2000) return { success: false, error: "Maximum 2000 lignes par import" };

    // Vérifier que le compte appartient à la société
    const account = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
      select: { id: true, powensAccountId: true, qontoAccountId: true, connectionId: true },
    });
    if (!account) return { success: false, error: "Compte introuvable" };
    // Compte relié à la banque (Powens, Qonto) : le solde vient de la banque et
    // ne se recalcule pas depuis les opérations (écart légitime possible).
    const isConnected = !!(account.powensAccountId || account.qontoAccountId || account.connectionId);

    // ── Charger les transactions existantes pour dédoublonnage ────────
    const importDates = rows
      .map((r) => parseStatementDate(r.transactionDate))
      .filter((d): d is Date => d !== null);
    if (importDates.length === 0) {
      const first = classifyStatementRows(rows, []).find((d) => d.kind === "invalid");
      return {
        success: false,
        error: `Aucune date valide dans le fichier${first && first.kind === "invalid" ? ` (${first.reason})` : ""}`,
      };
    }

    const minDate = new Date(Math.min(...importDates.map((d) => d.getTime())));
    const maxDate = new Date(Math.max(...importDates.map((d) => d.getTime())));
    // Élargir de ±2 jours pour couvrir les décalages
    minDate.setDate(minDate.getDate() - 2);
    maxDate.setDate(maxDate.getDate() + 2);

    const references = Array.from(
      new Set(rows.map((r) => r.reference?.trim()).filter((r): r is string => !!r))
    );

    const [existingTxs, knownRefs] = await Promise.all([
      prisma.bankTransaction.findMany({
        where: { bankAccountId, transactionDate: { gte: minDate, lte: maxDate } },
        select: {
          transactionDate: true,
          amount: true,
          label: true,
          reference: true,
          externalId: true,
          importBatch: true,
        },
      }),
      // Références déjà présentes sur le compte, toutes dates confondues : l'index
      // unique [bankAccountId, externalId] refuserait sinon l'insertion.
      references.length > 0
        ? prisma.bankTransaction.findMany({
            where: { bankAccountId, externalId: { in: references } },
            select: { externalId: true },
          })
        : Promise.resolve([] as Array<{ externalId: string | null }>),
    ]);

    const decisions = classifyStatementRows(
      rows,
      existingTxs ?? [],
      (knownRefs ?? []).map((t) => t.externalId).filter((id): id is string => !!id)
    );

    // ── Préparer les insertions ──────────────────────────────────────
    const batchId = "csv-import-" + String(Date.now());
    const rejected: ImportRejectedRow[] = [];
    const ignoredRows: ImportRejectedRow[] = [];
    let ignored = 0;
    const possibleDuplicates: ImportPossibleDuplicate[] = [];
    let possibleDuplicateCount = 0;
    let skipped = 0;
    let duplicates = 0;
    const toCreate: Array<{
      bankAccountId: string;
      transactionDate: Date;
      amount: number;
      label: string;
      reference: string | null;
      externalId: string | null;
      category: string | null;
      importBatch: string;
    }> = [];

    for (const decision of decisions) {
      if (decision.kind === "ignored") {
        ignored++;
        if (ignoredRows.length < MAX_LISTED) ignoredRows.push({ line: decision.line, reason: decision.reason });
        continue;
      }
      if (decision.kind === "invalid") {
        skipped++;
        if (rejected.length < MAX_LISTED) rejected.push({ line: decision.line, reason: decision.reason });
        continue;
      }
      if (decision.kind === "duplicate") {
        duplicates++;
        continue;
      }
      if (decision.possibleDuplicate) {
        possibleDuplicateCount++;
        if (possibleDuplicates.length < MAX_LISTED) {
          possibleDuplicates.push({
            line: decision.line,
            transactionDate: toDateKey(decision.date),
            amount: decision.amount,
            label: decision.label,
          });
        }
      }
      toCreate.push({
        bankAccountId,
        transactionDate: decision.date,
        amount: decision.amount,
        label: decision.label,
        reference: decision.reference,
        externalId: decision.reference,
        category: await applyAutoTag(societyId, decision.label),
        importBatch: batchId,
      });
    }

    // ── Écrire par lots : opérations + solde dans la même transaction ─
    let imported = 0;
    for (let i = 0; i < toCreate.length; i += IMPORT_BATCH_SIZE) {
      const lot = toCreate.slice(i, i + IMPORT_BATCH_SIZE);
      const created = await prisma.$transaction(async (tx) => {
        // Pas de skipDuplicates : les références connues sont déjà écartées ; une
        // insertion concurrente fait échouer le lot entier (rien d'écrit, solde intact).
        const result = await tx.bankTransaction.createMany({ data: lot });
        if (isConnected) {
          const delta = lot.reduce((sum, row) => sum + row.amount, 0);
          await tx.bankAccount.update({
            where: { id: bankAccountId },
            data: { currentBalance: { increment: delta } },
          });
          return result.count;
        }
        const [current, sum] = await Promise.all([
          tx.bankAccount.findUniqueOrThrow({
            where: { id: bankAccountId },
            select: { initialBalance: true },
          }),
          tx.bankTransaction.aggregate({ where: { bankAccountId }, _sum: { amount: true } }),
        ]);
        await tx.bankAccount.update({
          where: { id: bankAccountId },
          data: { currentBalance: (current.initialBalance ?? 0) + (sum._sum.amount ?? 0) },
        });
        return result.count;
      });
      imported += created;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankTransaction",
      entityId: batchId,
      details: {
        action: "csv_import",
        imported,
        skipped,
        ignored,
        duplicates,
        possibleDuplicates: possibleDuplicateCount,
        totalRows: rows.length,
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${bankAccountId}`);
    revalidatePath("/cashflow");
    revalidateSocietyAnalytics(societyId);

    return {
      success: true,
      data: {
        totalRows: rows.length,
        imported,
        skipped,
        ignored,
        duplicates,
        rejected,
        ignoredRows,
        possibleDuplicates,
        possibleDuplicateCount,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[importBankStatement]", error);
    return { success: false, error: "Erreur lors de l'import du relevé" };
  }
}
