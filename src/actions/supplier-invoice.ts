"use server";

import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";
import { guardPayment, PaymentConflict } from "@/lib/supplier-payment-check";

import { checkChargeDuplicate, DuplicateCharge, type Duplicate } from "@/lib/charge-duplicate";

import { randomUUID } from "node:crypto";
import { BANK_CHANGE_DELAY_MS, verifyUserPassword, sendBankChangeAlerts } from "@/lib/bank-change";
import { recentAdminRefusal } from "@/lib/security-alerts";
import { alertSupplierRequest, clearSupplierRequest } from "@/lib/supplier-bank-change";

import { isSocietyDocumentPath } from "@/lib/storage-paths";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import {
  assertAccountingAccountInSociety,
  assertBuildingInSociety,
  assertChargeCategoryInSociety,
  assertLeaseInSociety,
  assertTenantInSociety,
} from "@/lib/society-ownership";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import {
  ClosedFiscalYearError,
  NoOpenFiscalYearError,
  requireOpenFiscalYearIdForDate,
} from "@/lib/accounting-period";
import { getChargeAccountCodePrefixes, type ChargeAccountingCategory } from "@/lib/charge-accounting-mapping";
import { encrypt, decrypt } from "@/lib/encryption";
import { createQontoTransfer } from "@/lib/qonto";
import { assertSupplierIbanCleared } from "@/lib/supplier-iban-check";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import type { ActionResult } from "@/actions/society";
import { assertBalancedEntry, JournalBalanceError } from "@/lib/journal-balance";
import {
  buildSupplierInvoicePurchaseLines,
  computeSupplierInvoiceAmounts,
  SupplierInvoiceAccountingError,
} from "@/lib/supplier-invoice-accounting";
import {
  isSupplierInvoiceFinanciallyEditable,
  lockedFieldChanges,
  SUPPLIER_INVOICE_EDITABLE_STATUSES,
  SUPPLIER_INVOICE_LOCKED_FIELDS,
  SUPPLIER_INVOICE_LOCKED_MESSAGE,
} from "@/lib/supplier-invoice-editing";
import {
  uploadSupplierInvoiceSchema,
  updateSupplierInvoiceDataSchema,
  validateSupplierInvoiceSchema,
  rejectSupplierInvoiceSchema,
  markSupplierInvoicePaidSchema,
  type UploadSupplierInvoiceInput,
  type UpdateSupplierInvoiceDataInput,
  type MarkSupplierInvoicePaidInput,
} from "@/validations/supplier-invoice";

const REVALIDATE_PATH = "/banque/factures-fournisseurs";

/**
 * Transition de statut perdue (A42, A43) : une autre requête a déjà fait passer
 * la facture au statut suivant. Message renvoyé tel quel à l'utilisateur.
 */
class SupplierInvoiceTransitionError extends Error {}

type SupplierInvoiceAccountLookup = {
  findUnique: typeof prisma.accountingAccount.findUnique;
  findFirst: typeof prisma.accountingAccount.findFirst;
};

export type SupplierPaymentDashboard = {
  totalToPayAmount: number;
  totalToPayCount: number;
  overdueAmount: number;
  overdueCount: number;
  dueSoonAmount: number;
  dueSoonCount: number;
  submittedAmount: number;
  submittedCount: number;
};

const EMPTY_SUPPLIER_PAYMENT_DASHBOARD: SupplierPaymentDashboard = {
  totalToPayAmount: 0,
  totalToPayCount: 0,
  overdueAmount: 0,
  overdueCount: 0,
  dueSoonAmount: 0,
  dueSoonCount: 0,
  submittedAmount: 0,
  submittedCount: 0,
};

async function resolveSupplierInvoiceChargeAccount(
  accountingAccount: SupplierInvoiceAccountLookup,
  societyId: string,
  accountingAccountId: string | null,
  category?: ChargeAccountingCategory | null
) {
  if (accountingAccountId) {
    return accountingAccount.findUnique({ where: { id: accountingAccountId, societyId, isActive: true } });
  }

  for (const prefix of getChargeAccountCodePrefixes(category)) {
    const account = await accountingAccount.findFirst({
      where: { societyId, code: { startsWith: prefix }, isActive: true },
      orderBy: { code: "asc" },
    });
    if (account) return account;
  }

  return null;
}

// ─── Upload manuel d'une facture fournisseur ──────────────────────────────────

export async function uploadSupplierInvoice(
  societyId: string,
  input: UploadSupplierInvoiceInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = uploadSupplierInvoiceSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    // Le fichier doit avoir été déposé par /api/supplier-invoices/upload pour CETTE société :
    // le chemin est ensuite lu avec la clé « service role » (analyse IA).
    if (!isSocietyDocumentPath(parsed.data.storagePath, societyId, "supplier-invoices")) {
      return { success: false, error: "Fichier de facture invalide" };
    }

    const invoice = await prisma.supplierInvoice.create({
      data: {
        societyId,
        fileName: parsed.data.fileName,
        storagePath: parsed.data.storagePath,
        // Jamais une URL libre fournie par le client : la route d'upload renvoie le chemin.
        fileUrl: parsed.data.storagePath,
        fileSize: parsed.data.fileSize ?? null,
        status: "PENDING_REVIEW",
        source: "manual_upload",
        aiStatus: "pending",
        reference: `FINV-${Date.now()}`,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "SupplierInvoice",
      entityId: invoice.id,
      details: { fileName: parsed.data.fileName, source: "manual_upload" },
    });

    revalidatePath(REVALIDATE_PATH);
    return { success: true, data: { id: invoice.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[uploadSupplierInvoice]", error);
    return { success: false, error: "Erreur lors de l'upload" };
  }
}

// ─── Liste paginée ────────────────────────────────────────────────────────────

export async function getSupplierInvoicesPaginated(
  societyId: string,
  params: {
    page?: number;
    pageSize?: number;
    status?: string;
    buildingId?: string;
    search?: string;
    sortOrder?: "asc" | "desc";
  } = {}
) {
  if (!(await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" }))) return { data: [], total: 0 };

  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  const skip = (page - 1) * pageSize;
  const sortOrder = params.sortOrder ?? "desc";

  const where: Record<string, unknown> = { societyId };

  if (params.status) where.status = params.status;
  if (params.buildingId) where.buildingId = params.buildingId;

  if (params.search) {
    const q = params.search;
    where.OR = [
      { supplierName: { contains: q, mode: "insensitive" } },
      { invoiceNumber: { contains: q, mode: "insensitive" } },
    ];
  }

  const [data, total] = await Promise.all([
    prisma.supplierInvoice.findMany({
      where,
      select: {
        id: true, invoiceNumber: true, supplierName: true, createdAt: true, dueDate: true,
        amountTTC: true, status: true, paymentStatus: true, reference: true, invoiceDate: true,
        building: { select: { name: true } },
        lease: { select: { lot: { select: { number: true } } } },
      },
      orderBy: { createdAt: sortOrder },
      skip,
      take: pageSize,
    }),
    prisma.supplierInvoice.count({ where }),
  ]);

  return { data, total };
}

export async function getSupplierPaymentDashboard(
  societyId: string,
  referenceDate: Date = new Date(),
  options: { bankAccountIds?: string[] } = {}
): Promise<SupplierPaymentDashboard> {
  if (!(await getOptionalSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "read" }))) return EMPTY_SUPPLIER_PAYMENT_DASHBOARD;

  const startOfDay = new Date(referenceDate);
  startOfDay.setHours(0, 0, 0, 0);
  const dueSoonEnd = new Date(startOfDay);
  dueSoonEnd.setDate(dueSoonEnd.getDate() + 7);
  dueSoonEnd.setHours(23, 59, 59, 999);

  const bankAccountFilter =
    options.bankAccountIds && options.bankAccountIds.length > 0
      ? { bankAccountId: { in: options.bankAccountIds } }
      : {};
  const payableWhere: import("@/generated/prisma/client").Prisma.SupplierInvoiceWhereInput = {
    societyId,
    status: "VALIDATED",
    NOT: { charge: { isPaid: true } },
    OR: [{ paymentStatus: null }, { paymentStatus: { in: ["FAILED", "CANCELLED"] } }],
    ...bankAccountFilter,
  } as const;
  const overdueWhere = {
    ...payableWhere,
    dueDate: { lt: startOfDay },
  } as const;
  const dueSoonWhere = {
    ...payableWhere,
    dueDate: { gte: startOfDay, lte: dueSoonEnd },
  } as const;
  const submittedWhere = {
    societyId,
    status: "VALIDATED",
    paymentStatus: "SUBMITTED",
    ...bankAccountFilter,
  } as const;

  const [
    totalToPayAgg,
    overdueAgg,
    dueSoonAgg,
    submittedAgg,
    totalToPayCount,
    overdueCount,
    dueSoonCount,
    submittedCount,
  ] = await Promise.all([
    prisma.supplierInvoice.aggregate({ where: payableWhere, _sum: { amountTTC: true } }),
    prisma.supplierInvoice.aggregate({ where: overdueWhere, _sum: { amountTTC: true } }),
    prisma.supplierInvoice.aggregate({ where: dueSoonWhere, _sum: { amountTTC: true } }),
    prisma.supplierInvoice.aggregate({ where: submittedWhere, _sum: { amountTTC: true } }),
    prisma.supplierInvoice.count({ where: payableWhere }),
    prisma.supplierInvoice.count({ where: overdueWhere }),
    prisma.supplierInvoice.count({ where: dueSoonWhere }),
    prisma.supplierInvoice.count({ where: submittedWhere }),
  ]);

  return {
    totalToPayAmount: totalToPayAgg._sum.amountTTC ?? 0,
    totalToPayCount,
    overdueAmount: overdueAgg._sum.amountTTC ?? 0,
    overdueCount,
    dueSoonAmount: dueSoonAgg._sum.amountTTC ?? 0,
    dueSoonCount,
    submittedAmount: submittedAgg._sum.amountTTC ?? 0,
    submittedCount,
  };
}

// ─── Détail d'une facture ─────────────────────────────────────────────────────

export async function getSupplierInvoiceById(
  societyId: string,
  invoiceId: string
) {
  if (!(await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" }))) return null;

  return prisma.supplierInvoice.findFirst({
    where: {
      id: invoiceId,
      societyId,
      OR: [{ bankAccountId: null }, { bankAccount: { societyId } }],
    },
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
      societyId: true,
      status: true,
      reference: true,
      source: true,
      senderEmail: true,
      emailSubject: true,
      receivedAt: true,
      fileName: true,
      fileSize: true,
      mimeType: true,
      supplierName: true,
      supplierSiret: true,
      supplierAddress: true,
      // supplierIbanEncrypted intentionnellement exclu
      supplierBic: true,
      invoiceNumber: true,
      invoiceDate: true,
      dueDate: true,
      amountHT: true,
      amountVAT: true,
      amountTTC: true,
      vatRate: true,
      currency: true,
      description: true,
      periodStart: true,
      periodEnd: true,
      aiAnalyzedAt: true,
      aiConfidence: true,
      aiStatus: true,
      buildingId: true,
      leaseId: true,
      tenantId: true,
      categoryId: true,
      accountingAccountId: true,
      chargeId: true,
      journalEntryId: true,
      paymentMethod: true,
      paymentStatus: true,
      paymentScheduledAt: true,
      paymentExecutedAt: true,
      paymentReference: true,
      bankAccountId: true,
      qontoTransferId: true,
      bankJournalEntryId: true,
      rejectedAt: true,
      rejectedBy: true,
      rejectionReason: true,
      validatedAt: true,
      validatedBy: true,
      building: { select: { id: true, name: true, city: true } },
      lease: {
        select: {
          id: true,
          lot: {
            select: {
              id: true,
              number: true,
              building: { select: { id: true, name: true } },
            },
          },
        },
      },
      category: { select: { id: true, name: true, nature: true } },
      charge: { select: { id: true, amount: true, isPaid: true } },
      bankAccount: { select: { id: true, bankName: true, accountName: true } },
    },
  });
}

// ─── Mise à jour des données ──────────────────────────────────────────────────

export async function updateSupplierInvoiceData(
  societyId: string,
  input: UpdateSupplierInvoiceDataInput
): Promise<ActionResult<{ alerted: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    if (!societyId || (await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value !== societyId) {
      return { success: false, error: "Société active différente ou absente. Actualisez la page avant de réessayer." };
    }

    const parsed = updateSupplierInvoiceDataSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const existing = await prisma.supplierInvoice.findFirst({
      where: { id: parsed.data.id, societyId },
    });
    if (!existing) return { success: false, error: "Facture introuvable" };

    // Champs financiers verrouillés après validation (A64) : la charge et
    // l'écriture d'achat sont déjà passées sur les montants validés.
    const changedLockedFields = lockedFieldChanges(existing, parsed.data);
    if (changedLockedFields.length > 0 && !isSupplierInvoiceFinanciallyEditable(existing.status)) {
      return { success: false, error: SUPPLIER_INVOICE_LOCKED_MESSAGE };
    }

    // Anti-IDOR : chaque rattachement doit appartenir à la société.
    await assertBuildingInSociety(societyId, parsed.data.buildingId);
    await assertLeaseInSociety(societyId, parsed.data.leaseId);
    await assertTenantInSociety(societyId, parsed.data.tenantId);
    await assertChargeCategoryInSociety(societyId, parsed.data.categoryId);
    await assertAccountingAccountInSociety(societyId, parsed.data.accountingAccountId);

    // Extraire supplierIban pour chiffrement, ne pas le stocker en clair
    const { id, currentPassword, supplierIban, invoiceDate, dueDate, periodStart, periodEnd, ...rest } =
      parsed.data;

    // Construire l'objet de mise à jour
    const updateData: Record<string, unknown> = { ...rest };

    const request = supplierIban !== undefined ? randomUUID() : null;
    if (request) {
      if (existing.status !== "PENDING_REVIEW") return { success: false, error: SUPPLIER_INVOICE_LOCKED_MESSAGE };
      const refusal = await verifyUserPassword(context.userId, currentPassword)
        || await recentAdminRefusal(context.userId, societyId);
      if (refusal) return { success: false, error: refusal };
      if (existing.pendingBankRequestId) return { success: false, error: "Annulez d’abord la demande en cours." };
      Object.assign(updateData, {
        pendingIbanEncrypted: supplierIban ? encrypt(supplierIban) : null,
        pendingBankRequestId: request, pendingBankApprovedBy: null, pendingBankRequestedBy: context.userId,
        pendingBankAlertSentAt: null, pendingBankEffectiveAt: new Date(Date.now() + BANK_CHANGE_DELAY_MS),
      });
    }

    if (invoiceDate !== undefined) {
      updateData.invoiceDate = invoiceDate != null ? new Date(invoiceDate) : null;
    }
    if (dueDate !== undefined) {
      updateData.dueDate = dueDate != null ? new Date(dueDate) : null;
    }
    if (periodStart !== undefined) {
      updateData.periodStart = periodStart != null ? new Date(periodStart) : null;
    }
    if (periodEnd !== undefined) {
      updateData.periodEnd = periodEnd != null ? new Date(periodEnd) : null;
    }

    if (changedLockedFields.length > 0) {
      // Mise à jour conditionnelle : une validation intervenue depuis la
      // lecture ci-dessus fait échouer l'écriture (count = 0) au lieu de
      // modifier une facture déjà comptabilisée.
      const updated = await prisma.supplierInvoice.updateMany({
        where: { id, societyId, ...(request ? { pendingBankRequestId: null, updatedAt: existing.updatedAt } : {}), status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] } },
        data: updateData,
      });
      if (updated.count !== 1) {
        return { success: false, error: SUPPLIER_INVOICE_LOCKED_MESSAGE };
      }
    } else {
      // Aucun champ financier modifié : on ne réécrit pas les valeurs lues.
      for (const field of SUPPLIER_INVOICE_LOCKED_FIELDS) delete updateData[field];
      await prisma.supplierInvoice.update({
        where: { id },
        data: updateData,
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: id,
      details: { updatedFields: Object.keys(updateData) },
    });

    revalidatePath(REVALIDATE_PATH);
    return request ? { success: true, data: { alerted: await alertSupplierRequest(societyId, id, request) } } : { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateSupplierInvoiceData]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

// ─── Validation → création Charge + écriture comptable ───────────────────────

export async function validateSupplierInvoice(
  societyId: string,
  invoiceId: string,
  confirmed?: string
): Promise<ActionResult<{ chargeId: string | null; journalEntryId: string | null }> & { duplicate?: Duplicate }> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = validateSupplierInvoiceSchema.safeParse({ invoiceId });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, societyId },
      include: { category: { select: { name: true, nature: true } } },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    const version = invoiceId + "/" + invoice.updatedAt?.getTime() + "/";
    if (confirmed && (typeof confirmed !== "string" || !confirmed.startsWith(version))) {
      return { success: false, error: "Facture modifiée. Rechargez la page et vérifiez les données." };
    }
    if (invoice.pendingBankRequestId) return { success: false, error: "Changement bancaire en attente. Attendez son application ou annulez-le." };
    if (invoice.status !== "PENDING_REVIEW") {
      return { success: false, error: "Seules les factures en attente de révision peuvent être validées" };
    }

    // Vérification des champs obligatoires
    if (!invoice.buildingId) return { success: false, error: "Veuillez associer un immeuble avant de valider" };
    if (!invoice.accountingAccountId && !invoice.categoryId) {
      return { success: false, error: "Veuillez sélectionner un compte comptable (ou une catégorie) avant de valider" };
    }
    if (invoice.amountTTC == null) return { success: false, error: "Le montant TTC est requis" };
    if (!invoice.supplierName) return { success: false, error: "Le nom du fournisseur est requis" };
    if (!invoice.invoiceDate) return { success: false, error: "La date de facture est requise" };

    // HT déduit du TTC − TVA quand il manque ; HT + TVA ≠ TTC refusé (A41).
    const amounts = computeSupplierInvoiceAmounts({
      amountTTC: invoice.amountTTC,
      amountHT: invoice.amountHT,
      amountVAT: invoice.amountVAT,
    });
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { vatRegime: true },
    });
    const vatFranchise = society?.vatRegime === "FRANCHISE";

    const invoiceEntryDate = new Date(invoice.invoiceDate);

    const result = await prisma.$transaction(async (tx) => {
      // Exercice résolu DANS la transaction qui crée l'écriture : le verrou
      // FOR SHARE tient jusqu'à l'écriture, une clôture concurrente attend
      // (relecture A294, A2). Sans exercice ouvert : NoOpenFiscalYearError /
      // ClosedFiscalYearError, rien n'est validé.
      const invoiceFiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, invoiceEntryDate);

      // 0. Passage PENDING_REVIEW → VALIDATED par mise à jour conditionnelle,
      // AVANT la charge et l'écriture : de deux validations simultanées, une
      // seule obtient count = 1, l'autre ne crée rien (A42).
      const validatedAt = new Date();
      const claimed = await tx.supplierInvoice.updateMany({
        where: { id: invoiceId, societyId, updatedAt: invoice.updatedAt, status: "PENDING_REVIEW", pendingBankRequestId: null },
        data: { status: "VALIDATED", validatedAt, validatedBy: context.userId },
      });
      if (claimed.count !== 1) {
        throw new SupplierInvoiceTransitionError("Cette facture a déjà été validée ou modifiée. Rechargez la page.");
      }

      // 1. Résoudre le compte débité : compte sélectionné en priorité,
      // sinon mapping métier par catégorie.
      const [compteDebit, compte401] = await Promise.all([
        resolveSupplierInvoiceChargeAccount(tx.accountingAccount, societyId, invoice.accountingAccountId, invoice.category),
        tx.accountingAccount.findFirst({
          where: { societyId, code: { startsWith: "401" }, isActive: true },
          orderBy: { code: "asc" },
        }),
      ]);

      // 1 bis. Compte de charge ou compte fournisseur 401 absent : validation
      // refusée, jamais de facture validée sans écriture d'achat (rattrapage
      // du 17/12/2026 : 13 factures validées sans écriture, faute de compte
      // 401). La transaction annule le passage à VALIDATED.
      if (!compteDebit) {
        throw new SupplierInvoiceAccountingError(
          "Compte de charge introuvable pour cette facture : choisissez un compte comptable existant (ou créez-le dans Comptabilité › Plan comptable) avant de valider."
        );
      }
      if (!compte401) {
        throw new SupplierInvoiceAccountingError(
          "Compte fournisseur 401 introuvable : créez-le dans le plan comptable (Comptabilité › Plan comptable) avant de valider cette facture."
        );
      }
      const isFixedAsset = compteDebit.type === "2";

      // 2. Créer la Charge uniquement pour une dépense de classe 6.
      let charge: { id: string } | null = null;
      if (invoice.categoryId && !isFixedAsset) {
        await checkChargeDuplicate(tx, {
          societyId, buildings: [invoice.buildingId!], date: new Date(invoice.invoiceDate!), amount: invoice.amountTTC!,
          supplier: invoice.supplierName ?? undefined, reference: invoice.invoiceNumber ?? undefined,
        }, confirmed?.slice(version.length)).catch(error => {
          if (error instanceof DuplicateCharge) error.duplicate.token = version + error.duplicate.token;
          throw error;
        });
        charge = await tx.charge.create({
          data: {
            societyId,
            buildingId: invoice.buildingId!,
            categoryId: invoice.categoryId,
            description: `Facture ${invoice.supplierName}${invoice.invoiceNumber ? " n°" + invoice.invoiceNumber : ""}`,
            amount: invoice.amountTTC!,
            date: new Date(invoice.invoiceDate!),
            periodStart: invoice.periodStart ?? new Date(invoice.invoiceDate!),
            periodEnd: invoice.periodEnd ?? new Date(invoice.invoiceDate!),
            supplierName: invoice.supplierName,
            invoiceUrl: invoice.fileUrl,
            isPaid: false,
          },
        });
      }

      // 3. Écriture comptable AC.
      // Compte de TVA déductible : exigé si la société est assujettie et la
      // facture porte de la TVA ; sinon (franchise) TVA incluse dans la charge.
      let compteTva: { id: string } | null = null;
      if (amounts.vat > 0 && !vatFranchise) {
        const tvaPrefix = isFixedAsset ? "44562" : "44566";
        compteTva = await tx.accountingAccount.findFirst({
          where: { societyId, code: { startsWith: tvaPrefix }, isActive: true },
        });
      }
      // Lève SupplierInvoiceAccountingError (compte de TVA absent) ou
      // JournalBalanceError : la transaction annule alors la validation.
      const lines = buildSupplierInvoicePurchaseLines({
        amounts,
        chargeAccountId: compteDebit.id,
        supplierAccountId: compte401.id,
        vatAccountId: compteTva?.id ?? null,
        isFixedAsset,
        vatFranchise,
        chargeLabel: invoice.description ?? invoice.supplierName!,
        supplierLabel: invoice.supplierName!,
      });

      const entry = await tx.journalEntry.create({
        data: {
          societyId,
          fiscalYearId: invoiceFiscalYearId,
          journalType: "AC",
          entryDate: invoiceEntryDate,
          piece: invoice.invoiceNumber ?? undefined,
          label: `Facture fournisseur - ${invoice.supplierName}`,
          status: "BROUILLON",
          lines: { create: lines },
        },
      });
      const journalEntryId = entry.id;

      // 4. Rattacher la charge et l'écriture (le statut est déjà posé en 0.)
      await tx.supplierInvoice.update({
        where: { id: invoiceId },
        data: {
          chargeId: charge?.id ?? null,
          journalEntryId,
        },
      });

      return { chargeId: charge?.id ?? null, journalEntryId };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: invoiceId,
      details: {
        action: "validated",
        duplicateReviewed: !!confirmed,
        chargeId: result.chargeId,
        journalEntryId: result.journalEntryId,
      },
    });

    revalidatePath("/charges");
    revalidatePath(REVALIDATE_PATH);
    return { success: true, data: result };
  } catch (error) {
    if (error instanceof DuplicateCharge) return { success: false, error: error.message, duplicate: error.duplicate };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (
      error instanceof SupplierInvoiceTransitionError ||
      error instanceof SupplierInvoiceAccountingError ||
      error instanceof JournalBalanceError
    ) {
      return { success: false, error: error.message };
    }
    console.error("[validateSupplierInvoice]", error);
    return { success: false, error: "Erreur lors de la validation" };
  }
}

// ─── Rejet ────────────────────────────────────────────────────────────────────

export async function rejectSupplierInvoice(
  societyId: string,
  invoiceId: string,
  reason: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = rejectSupplierInvoiceSchema.safeParse({ invoiceId, reason });
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const existing = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, societyId },
    });
    if (!existing) return { success: false, error: "Facture introuvable" };

    const rejected = await prisma.supplierInvoice.updateMany({
      where: { id: invoiceId, societyId, status: "PENDING_REVIEW", pendingBankRequestId: null },
      data: {
        status: "REJECTED",
        rejectedAt: new Date(),
        rejectedBy: context.userId,
        rejectionReason: reason,
      },
    });
    if (!rejected.count) return { success: false, error: "Facture déjà traitée ou demande bancaire à annuler." };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: invoiceId,
      details: { action: "rejected", reason },
    });

    revalidatePath(REVALIDATE_PATH);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[rejectSupplierInvoice]", error);
    return { success: false, error: "Erreur lors du rejet" };
  }
}

// ─── Marquage paiement manuel ─────────────────────────────────────────────────

export async function markSupplierInvoicePaid(
  societyId: string,
  input: MarkSupplierInvoicePaidInput,
  review?: string
): Promise<ActionResult<{ bankJournalEntryId: string | null }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = markSupplierInvoicePaidSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: parsed.data.invoiceId, societyId },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "VALIDATED") {
      return { success: false, error: "Seules les factures validées peuvent être marquées comme payées" };
    }

    const bankAccountCount = await prisma.bankAccount.count({
      where: { id: parsed.data.bankAccountId, societyId },
    });
    if (bankAccountCount !== 1) {
      return { success: false, error: "Compte bancaire introuvable dans cette société" };
    }

    const paidEntryDate = new Date(parsed.data.paidAt);

    const result = await prisma.$transaction(async (tx) => {
      // Exercice résolu et verrouillé (FOR SHARE) dans la transaction qui crée
      // l'écriture de règlement (relecture A294, A2).
      const paidFiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, paidEntryDate);

      await guardPayment(tx, societyId, invoice, review);
      // 0. Passage VALIDATED → PAID par mise à jour conditionnelle, AVANT
      // l'écriture bancaire : de deux marquages simultanés, un seul obtient
      // count = 1, l'autre ne crée rien (A43).
      const claimed = await tx.supplierInvoice.updateMany({
        where: { id: parsed.data.invoiceId, societyId, status: "VALIDATED", updatedAt: invoice.updatedAt,
          OR: [{paymentStatus:null},{paymentStatus:{in:["FAILED","CANCELLED"]}}], NOT:{charge:{isPaid:true}} },
        data: {
          status: "PAID",
          paymentMethod: "MANUAL",
          paymentStatus: "SUBMITTED",
          paymentExecutedAt: new Date(parsed.data.paidAt),
          paymentReference: parsed.data.reference ?? null,
          bankAccountId: parsed.data.bankAccountId,
        },
      });
      if (claimed.count !== 1) {
        throw new SupplierInvoiceTransitionError("Cette facture a déjà été marquée comme payée");
      }

      // 1. Chercher les comptes 401 et 512
      const [compte401, compte512] = await Promise.all([
        tx.accountingAccount.findFirst({
          where: { societyId, code: { startsWith: "401" }, isActive: true },
          orderBy: { code: "asc" },
        }),
        tx.accountingAccount.findFirst({
          where: { societyId, code: { startsWith: "512" }, isActive: true },
          orderBy: { code: "asc" },
        }),
      ]);

      // 2. Créer l'écriture bancaire BQUE si les comptes existent
      let bankJournalEntryId: string | null = null;

      if (compte401 && compte512 && invoice.amountTTC != null) {
        const bankLines = [
          {
            accountId: compte401.id,
            debit: invoice.amountTTC,
            credit: 0,
            label: invoice.supplierName ?? "",
          },
          {
            accountId: compte512.id,
            debit: 0,
            credit: invoice.amountTTC,
            label: invoice.supplierName ?? "",
          },
        ];
        assertBalancedEntry(bankLines);
        const entry = await tx.journalEntry.create({
          data: {
            societyId,
            fiscalYearId: paidFiscalYearId,
            journalType: "BQUE",
            entryDate: paidEntryDate,
            piece: parsed.data.reference ?? undefined,
            label: `Règlement facture fournisseur - ${invoice.supplierName ?? invoice.reference}`,
            status: "BROUILLON",
            lines: { create: bankLines },
          },
        });
        bankJournalEntryId = entry.id;
      }

      // 3. Marquer la charge comme payée
      if (invoice.chargeId) {
        await tx.charge.update({
          where: { id: invoice.chargeId },
          data: { isPaid: true },
        });
      }

      // 4. Rattacher l'écriture bancaire (le statut est déjà posé en 0.)
      await tx.supplierInvoice.update({
        where: { id: parsed.data.invoiceId },
        data: { bankJournalEntryId },
      });

      return { bankJournalEntryId };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: parsed.data.invoiceId,
      details: {
        action: "marked_paid",
        paidAt: parsed.data.paidAt,
        bankAccountId: parsed.data.bankAccountId,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    return { success: true, data: result };
  } catch (error) {
    if (error instanceof PaymentConflict) return { success:false,error:error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof SupplierInvoiceTransitionError || error instanceof JournalBalanceError) {
      return { success: false, error: error.message };
    }
    console.error("[markSupplierInvoicePaid]", error);
    return { success: false, error: "Erreur lors du marquage comme payé" };
  }
}

// ─── Initiation d'un virement Qonto ──────────────────────────────────────────

export async function initiateQontoPayment(
  societyId: string,
  invoiceId: string,
  bankAccountId: string,
  review?: string
): Promise<ActionResult<{ qontoTransferId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, societyId },
      include: { charge: { select: { isPaid: true } } },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.charge?.isPaid) return { success: false, error: "Charge déjà réglée. Vérifiez le rapprochement bancaire." };
    if (invoice.status !== "VALIDATED") {
      return { success: false, error: "Seules les factures validées peuvent être payées via Qonto" };
    }
    if (!invoice.supplierIbanEncrypted) {
      return { success: false, error: "L'IBAN du fournisseur est requis pour un virement Qonto" };
    }
    const ibanBlock = await assertSupplierIbanCleared(societyId, invoice.id);
    if (ibanBlock) return { success: false, error: ibanBlock };
    if (invoice.amountTTC == null) {
      return { success: false, error: "Le montant TTC est requis" };
    }
    if (!invoice.supplierName) {
      return { success: false, error: "Le nom du fournisseur est requis" };
    }

    // Récupérer le compte bancaire et la connexion Qonto
    const bankAccount = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
      include: {
        connection: true,
      },
    });

    if (!bankAccount) return { success: false, error: "Compte bancaire introuvable" };
    if (!bankAccount.connection) return { success: false, error: "Aucune connexion bancaire associée à ce compte" };
    if (bankAccount.connection.provider !== "QONTO") {
      return { success: false, error: "Ce compte n'est pas un compte Qonto" };
    }
    if (
      !bankAccount.connection.qontoSlugEncrypted ||
      !bankAccount.connection.qontoSecretKeyEncrypted
    ) {
      return { success: false, error: "Identifiants Qonto manquants" };
    }
    if (!bankAccount.qontoAccountId) {
      return { success: false, error: "Identifiant de compte Qonto manquant" };
    }

    // Déchiffrer les identifiants Qonto
    const qontoSlug = decrypt(bankAccount.connection.qontoSlugEncrypted);
    const qontoSecretKey = decrypt(bankAccount.connection.qontoSecretKeyEncrypted);
    const supplierIban = decrypt(invoice.supplierIbanEncrypted);

    // La fusion modifie la version de la facture sous le même verrou de ligne.
    const reserved = await prisma.$transaction(async tx => {
      await guardPayment(tx, societyId, invoice, review);
      return tx.supplierInvoice.updateMany({
      where: { id: invoiceId, societyId, updatedAt: invoice.updatedAt, status: "VALIDATED",
        OR: [{ paymentStatus: null }, { paymentStatus: { in: ["FAILED", "CANCELLED"] } }],
        NOT: { charge: { isPaid: true } } },
      data: { paymentMethod: "QONTO", paymentStatus: "PENDING" },
    });
    });
    if (reserved.count !== 1) return { success: false, error: "Facture modifiée ou paiement en cours. Actualisez la page." };

    // Initier le virement via l'API Qonto
    const transfer = await createQontoTransfer(
      qontoSlug,
      qontoSecretKey,
      bankAccount.qontoAccountId,
      {
        beneficiary_name: invoice.supplierName,
        beneficiary_iban: supplierIban,
        beneficiary_bic: invoice.supplierBic ?? undefined,
        amount_cents: Math.round(invoice.amountTTC * 100),
        currency: "EUR",
        note: invoice.description ?? undefined,
        reference: invoice.invoiceNumber ?? undefined,
      }
    );

    // Mettre à jour la facture
    await prisma.supplierInvoice.update({
      where: { id: invoiceId },
      data: {
        paymentMethod: "QONTO",
        paymentStatus: "SUBMITTED",
        qontoTransferId: transfer.id,
        paymentScheduledAt: new Date(),
        bankAccountId,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: invoiceId,
      details: {
        action: "qonto_payment_initiated",
        qontoTransferId: transfer.id,
        bankAccountId,
      },
    });

    revalidatePath(REVALIDATE_PATH);
    return { success: true, data: { qontoTransferId: transfer.id } };
  } catch (error) {
    if (error instanceof PaymentConflict) return { success:false,error:error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[initiateQontoPayment]", error);
    return { success: false, error: "Virement non confirmé. Vérifiez Qonto et le rapprochement avant toute nouvelle tentative." };
  }
}

export async function cancelSupplierRequest(societyId: string, id: string, request: string): Promise<ActionResult<{ alerted: boolean }>> {
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
  if (!request) return { success: false, error: "Demande invalide" };
  const where = { id, societyId, pendingBankRequestId: request, status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] } };
  const row = await prisma.supplierInvoice.findFirst({ where });
  if (!row || !(await prisma.supplierInvoice.updateMany({ where, data: clearSupplierRequest })).count)
    return { success: false, error: "Demande déjà traitée" };
  await createAuditLog({ societyId, userId, action: "UPDATE", entity: "SupplierInvoice", entityId: id, details: { event: "BANK_CANCELLED" } });
  const alerted = await sendBankChangeAlerts({
    holder: { kind: "society", id: societyId, label: "Facture fournisseur " + row.reference, supplierInvoiceId: id },
    actorUserId: userId, event: "cancelled", oldIbanEncrypted: row.supplierIbanEncrypted,
    newIbanEncrypted: row.pendingIbanEncrypted, effectiveAt: new Date(),
  });
  revalidatePath(REVALIDATE_PATH);
  return { success: true, data: { alerted: alerted > 0 } };
}
