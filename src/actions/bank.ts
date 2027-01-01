"use server";

import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeLabel } from "@/lib/normalize-label";
import { toCents } from "@/lib/money-cents";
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
  classifyStatementRows, statementConflict, toDateKey,
  parseStatementDate,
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
class ImportConflict extends Error {}
const MAX_LISTED = 100;

export type StatementReview = {
  error?: string;
  possibleLines?: number[];
  skipped: number[];
  pairs: { lines:number[]; label:string; date:string; cents:number; present:number; add:number }[];
  token?: string;
};

async function reviewStatement(db: Prisma.TransactionClient, societyId:string, bankAccountId:string, userId:string, rows:ImportRow[]) {
  const dates=rows.flatMap(row=>parseStatementDate(row.transactionDate) ?? []).map(d=>d.getTime());
  const references=[...new Set(rows.flatMap(r=>r.reference?.trim() || []))];
  const existing=await db.bankTransaction.findMany({
    where:{bankAccountId,bankAccount:{societyId},OR:[
      {transactionDate:{gte:new Date(Math.min(...dates)-2*86400000),lte:new Date(Math.max(...dates)+2*86400000)}},
      {externalId:{in:references}}, {reference:{in:references}},
    ]},
    select:{id:true,transactionDate:true,amount:true,label:true,reference:true,externalId:true,importBatch:true},
    orderBy:{id:"asc"},
  });
  const decisions=classifyStatementRows(rows,existing,existing.flatMap(t =>
    t.reference?.trim() && !/^(sync-|qonto-sync-)/.test(t.importBatch ?? "") ? [t.reference.trim()] : []));
  const review:StatementReview={
    skipped:decisions.flatMap(d=>d.kind==="duplicate"?[d.index]:[]),pairs:[],
  };
  review.error=statementConflict(rows,existing) ?? undefined;

  // Une ressemblance déclenche le contrôle. Seule une égalité stricte autorise
  // la confirmation, avec un plafond de deux débits sur le compte.
  const incoming=decisions.filter(d=>d.kind==="new");
  const groups=new Map<string,typeof incoming>();
  const key=(amount:number,label:string)=>JSON.stringify([toCents(amount),normalizeLabel(label)]);
  const history=new Map<string,typeof existing>();
  for(const t of existing){
    const k=key(t.amount,t.label);
    if(!history.has(k)) history.set(k,[]);
    history.get(k)!.push(t);
  }
  for(const d of incoming){
    const k=key(d.amount,d.label);
    if(!groups.has(k)) groups.set(k,[]);
    groups.get(k)!.push(d);
  }
  const done=new Set<number>();
  const possibleLines=new Set<number>();
  const day=(date:Date)=>Date.parse(toDateKey(date))/86400000;
  for(const d of incoming){
    if(!d.possibleDuplicate || done.has(d.index)) continue;
    const k=key(d.amount,d.label);
    const near=groups.get(k)!.filter(r=>Math.abs(day(r.date)-day(d.date))<=1);
    const prior=(history.get(k)??[]).filter(r=>Math.abs(day(r.transactionDate)-day(d.date))<=1);
    for(const r of near) possibleLines.add(r.line);
    const exact=d.amount<0 && near.length<=2 &&
      near.every(r=>!r.reference && r.label===d.label && day(r.date)===day(d.date)) &&
      prior.every(r=>!r.reference && !r.externalId && r.label===d.label && day(r.transactionDate)===day(d.date));
    if(!exact || prior.length>=2 || near.length+prior.length<2){
      review.error ??= "Ligne "+d.line+" : doublon possible. "+(exact && prior.length>=2
        ?"Deux débits sont déjà présents sur le compte."
        :"Vérifiez les dates, les libellés, les montants et les références sur le relevé original.")+
        " Import suspendu, aucune opération ajoutée.";
      for(const r of near) done.add(r.index);
      continue;
    }
    const add=2-prior.length;
    for(const r of near) done.add(r.index);
    if(near.length>add) review.skipped.push(near[0].index);
    review.pairs.push({lines:near.map(r=>r.line),label:d.label,date:toDateKey(d.date),cents:toCents(d.amount),present:prior.length,add});
  }
  if(review.error && possibleLines.size) review.possibleLines=[...possibleLines];
  if(!review.error && review.pairs.length){
    review.token=createHash("sha256").update(JSON.stringify([societyId,bankAccountId,userId,
      rows.map(r=>[r.line,r.transactionDate,r.label,r.amount,r.reference,r.amountError]),existing,review.pairs])).digest("hex");
  }
  return {decisions,review};
}

export async function previewBankStatement(societyId:string,bankAccountId:string,rows:ImportRow[]):Promise<StatementReview>{
  await requireSocietyActionContext(societyId,{minRole:"COMPTABLE",module:"banque",permission:"read"});
  const {userId}=await requireSocietyActionContext(societyId,{minRole:"COMPTABLE",module:"banque",permission:"write"});
  const blocked=(error:string)=>({error,pairs:[],skipped:[]});
  if(!rows.length || rows.length>2000 || !rows.some(r=>parseStatementDate(r.transactionDate)))
    return blocked("Vérifiez les dates et la limite de 2 000 lignes par import.");
  const account=await prisma.bankAccount.findFirst({where:{id:bankAccountId,societyId},select:{id:true}});
  if(!account) return blocked("Compte introuvable");
  return (await reviewStatement(prisma,societyId,bankAccountId,userId,rows)).review;
}

/**
 * Importe un relevé bancaire en masse.
 *
 * Chaque ligne reçue a un sort (A237) : importée, rejetée avec son motif,
 * ignorée explicitement (ligne vide ou de total sans date) ou doublon ; le
 * résultat donne les quatre totaux, dont la somme vaut `totalRows`.
 *
 * Toutes les tranches sont atomiques. Une référence stable strictement conforme
 * est ignorée. Une référence contradictoire ou une ressemblance ambiguë bloque
 * le fichier entier. Un compte manuel est recalculé dans la transaction.
 * - Compte relié à la banque (Powens, Qonto) : le solde vient de la banque et
 *   peut légitimement différer de la somme des opérations (historique partiel) ;
 *   il est **incrémenté** du montant du lot, dans la même transaction.
 */
export async function importBankStatement(
  societyId: string,
  bankAccountId: string,
  rows: ImportRow[],
  confirmation?: { token:string; confirmed:true }
): Promise<ActionResult<ImportBankStatementResult>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    if (rows.length === 0) return { success: false, error: "Aucune ligne à importer" };
    if (rows.length > 2000) return { success: false, error: "Maximum 2000 lignes par import" };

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

    const outcome = await prisma.$transaction(async tx => {
      // Une lecture fraîche après attente du verrou voit le fichier concurrent validé.
      await tx.$queryRaw`SELECT id FROM "BankAccount" WHERE id=${bankAccountId} AND "societyId"=${societyId} FOR UPDATE`;
      // Vérifier que le compte appartient à la société
      const account = await tx.bankAccount.findFirst({
        where: { id: bankAccountId, societyId },
        select: { id: true, powensAccountId: true, qontoAccountId: true, connectionId: true },
      });
      if (!account) throw new ImportConflict("Compte introuvable");
      // Compte relié à la banque (Powens, Qonto) : le solde vient de la banque et
      // ne se recalcule pas depuis les opérations (écart légitime possible).
      const isConnected = !!(account.powensAccountId || account.qontoAccountId || account.connectionId);

      const {decisions,review}=await reviewStatement(tx,societyId,bankAccountId,context.userId,rows);
      if(review.error) throw new ImportConflict(review.error);
      if(confirmation || review.pairs.length){
        if(!review.token || confirmation?.confirmed!==true || confirmation.token!==review.token)
          throw new ImportConflict("Import suspendu pour doublon possible. Actualisez l’aperçu et vérifiez le relevé original avant de confirmer.");
      }
      const skippedIndexes=new Set(review.skipped);

      // ── Préparer les insertions ──────────────────────────────────────
      const batchId = "csv-import-" + crypto.randomUUID();
      const rejected: ImportRejectedRow[] = [];
      const ignoredRows: ImportRejectedRow[] = [];
      let ignored = 0;
      const possibleDuplicates: ImportPossibleDuplicate[] = [];
      const possibleDuplicateCount = 0;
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
        if (decision.kind === "duplicate" || skippedIndexes.has(decision.index)) {
          duplicates++;
          continue;
        }
        toCreate.push({
          bankAccountId,
          transactionDate: decision.date,
          amount: decision.amount,
          label: decision.label,
          reference: decision.reference,
          externalId: decision.reference,
          category: null,
          importBatch: batchId,
        });
      }

      // Les compteurs de classement appartiennent à la même transaction que le solde.
      const labels = toCreate.map(row=>normalizeLabel(row.label));
      const tags = await tx.transactionAutoTag.findMany({
        where:{societyId,normalizedLabel:{in:[...new Set(labels.filter(l=>l.length>=3))]}},
        select:{normalizedLabel:true,category:true},
      });
      const categories = new Map(tags.map(t=>[t.normalizedLabel,t.category]));
      const hits = new Map<string,number>();
      toCreate.forEach((row,i)=>{
        row.category = categories.get(labels[i]) ?? null;
        if(row.category) hits.set(labels[i],(hits.get(labels[i]) ?? 0)+1);
      });
      for (const [normalizedLabel,increment] of hits) {
        await tx.transactionAutoTag.update({where:{societyId_normalizedLabel:{societyId,normalizedLabel}},
          data:{hitCount:{increment}}});
      }
      let imported = 0;
      for (let i=0;i<toCreate.length;i+=IMPORT_BATCH_SIZE) {
        const lot=toCreate.slice(i,i+IMPORT_BATCH_SIZE);
        const result=await tx.bankTransaction.createMany({data:lot});
        if(result.count!==lot.length) throw new ImportConflict("Import incomplet, aucune opération ajoutée.");
        imported+=result.count;
      }
      if(imported) {
        if(isConnected) {
          const delta=toCreate.reduce((sum,row)=>sum+toCents(row.amount),0)/100;
          await tx.bankAccount.update({where:{id:bankAccountId},data:{currentBalance:{increment:delta}}});
        } else {
          const current=await tx.bankAccount.findUniqueOrThrow({where:{id:bankAccountId},select:{initialBalance:true}});
          const sum=await tx.bankTransaction.aggregate({where:{bankAccountId},_sum:{amount:true}});
          await tx.bankAccount.update({where:{id:bankAccountId},data:{currentBalance:
            (toCents(current.initialBalance ?? 0)+toCents(sum._sum.amount ?? 0))/100}});
        }
      }
      if(review.pairs.length) await tx.auditLog.create({data:{
        userId:context.userId,societyId,action:"CREATE",entity:"BankTransaction",entityId:batchId,
        details:{action:"distinct_debits_confirmed",bankAccountId,
          pairs:review.pairs.map(({lines,cents,present,add})=>({lines,cents,present,add}))},
      }});
      return {batchId,imported,skipped,ignored,duplicates,rejected,ignoredRows,possibleDuplicates,possibleDuplicateCount};
    }, {isolationLevel:"ReadCommitted",timeout:30000});
    const {batchId,imported,skipped,ignored,duplicates,rejected,ignoredRows,possibleDuplicates,possibleDuplicateCount}=outcome;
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
    if (error instanceof ImportConflict) return {success:false,error:error.message};
    console.error("[importBankStatement]", error);
    return { success: false, error: "Erreur lors de l'import du relevé" };
  }
}
