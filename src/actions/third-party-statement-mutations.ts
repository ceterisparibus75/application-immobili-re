"use server";

import {bankMetadata,isBankDocument} from "@/lib/bank-document";
import {isSafeStoragePath} from "@/lib/storage-paths";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import {
  assertBuildingInSociety,
  assertChargeCategoriesInSociety,
  assertContactInSociety,
  assertLeasesInSociety,
} from "@/lib/society-ownership";
import {
  createStatementSchema,
  updateStatementSchema,
  recordStatementPaymentSchema,
  type CreateStatementInput,
  type UpdateStatementInput,
  type RecordStatementPaymentInput,
} from "@/validations/third-party-statement";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { verifyStatementLines } from "@/actions/third-party-statement-shared";
import type {
  LeaseForVerification,
  VerificationResult,
} from "@/actions/third-party-statement-shared";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { settleAgencyShare } from "@/lib/agency-settlement";
import { ClosedFiscalYearError, NoOpenFiscalYearError } from "@/lib/accounting-period";
import { JournalBalanceError } from "@/lib/journal-balance";
import { lockBankTransaction, lockInvoices, PaymentConflictError } from "@/lib/payment-locks";
import { becamePaid, emitPaymentOutcome } from "@/lib/webhooks/business-events";

export async function statementSource(societyId:string,buildingId:string,id:string){
  await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" });
  if(!societyId || !buildingId || !id)return null;
  const doc=await prisma.document.findFirst({
    where:{id,societyId,buildingId,building:{societyId},deletedAt:null,leaseId:null,thirdPartyStatement:null},
    select:{...bankMetadata,parentDocument:{select:bankMetadata},versions:{select:bankMetadata}}
  });
  if(!doc || isBankDocument(doc) || !isSafeStoragePath(doc.storagePath) || !doc.storagePath.startsWith("documents/"+societyId+"/"))return null;
  return {url:"/api/storage/view?path="+encodeURIComponent(doc.storagePath),name:doc.fileName};
}

export async function createStatement(
  societyId: string,
  input: CreateStatementInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = createStatementSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    if(data.sourceDocumentId && (data.type!=="DECOMPTE_CHARGES" || !data.buildingId ||
      !await statementSource(societyId,data.buildingId,data.sourceDocumentId)))
      return {success:false,error:"Pièce GED indisponible ou déjà rattachée à un relevé."};

    // Vérifier l'immeuble si type syndic
    if (data.buildingId) {
      const building = await prisma.building.findFirst({
        where: { id: data.buildingId, societyId },
      });
      if (!building) return { success: false, error: "Immeuble introuvable" };
    }

    // Vérifier le(s) bail(s)
    const allLeaseIds: string[] = [];
    if (data.leaseId) allLeaseIds.push(data.leaseId);
    if (data.leaseIds) {
      for (const lid of data.leaseIds) {
        if (!allLeaseIds.includes(lid)) allLeaseIds.push(lid);
      }
    }

    if (allLeaseIds.length > 0) {
      const leases = await prisma.lease.findMany({
        where: { id: { in: allLeaseIds }, societyId },
        select: { id: true },
      });
      if (leases.length !== allLeaseIds.length) {
        return { success: false, error: "Un ou plusieurs baux introuvables" };
      }
    }

    // Vérifier le contact si renseigné (anti-IDOR : contact de la société uniquement)
    if (data.contactId) {
      const contact = await prisma.contact.findFirst({
        where: { id: data.contactId, societyId },
      });
      if (!contact) return { success: false, error: "Contact introuvable" };
    }

    // Anti-IDOR : baux et catégories cités dans les lignes
    await assertLeasesInSociety(societyId, data.lines.map((line) => line.leaseId));
    await assertChargeCategoriesInSociety(societyId, data.lines.map((line) => line.categoryId));

    // Transaction : créer le relevé + lignes + liaisons baux + éventuellement des charges
    const result = await prisma.$transaction(async (tx) => {
      if(data.sourceDocumentId)await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${data.sourceDocumentId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      if(data.sourceDocumentId){
        const assigned=await tx.syndicEvidence.findUnique({where:{documentId:data.sourceDocumentId}});
        if(assigned && (assigned.societyId!==societyId || assigned.buildingId!==data.buildingId || assigned.kind!=="STATEMENT" ||
            !assigned.fiscalYear || !data.periodStart.startsWith(assigned.fiscalYear+"-") || !data.periodEnd.startsWith(assigned.fiscalYear+"-")))
          throw new Error("Classement du décompte à vérifier dans les extranets syndics.");
      }
      if(data.sourceDocumentId && !await tx.document.findFirst({
        where:{id:data.sourceDocumentId,buildingId:data.buildingId,societyId,deletedAt:null,thirdPartyStatement:null},select:{id:true}
      }))throw new Error("Pièce indisponible");
      const statement = await tx.thirdPartyStatement.create({
        data: {
          societyId,
          ...(data.sourceDocumentId?{documentId:data.sourceDocumentId}:{}),
          buildingId: data.buildingId ?? null,
          leaseId: data.leaseId ?? (allLeaseIds.length === 1 ? allLeaseIds[0] : null),
          type: data.type,
          thirdPartyName: data.thirdPartyName,
          contactId: data.contactId ?? null,
          reference: data.reference ?? null,
          periodStart: new Date(data.periodStart),
          periodEnd: new Date(data.periodEnd),
          periodLabel: data.periodLabel ?? null,
          receivedDate: new Date(data.receivedDate),
          dueDate: data.dueDate ? new Date(data.dueDate) : null,
          totalAmount: data.totalAmount,
          netAmount: data.netAmount ?? null,
          notes: data.notes ?? null,
          lines: {
            create: data.lines.map((line) => ({
              lineType: line.lineType,
              label: line.label,
              amount: line.amount,
              categoryId: line.categoryId ?? null,
              nature: line.nature ?? null,
              recoverableRate: line.recoverableRate ?? null,
              leaseId: line.leaseId ?? null,
            })),
          },
        },
      });

      // Créer les liaisons baux (multi-baux)
      if (allLeaseIds.length > 0) {
        const leasesData = data.leases ?? [];
        for (const leaseId of allLeaseIds) {
          const leaseInfo = leasesData.find((l) => l.leaseId === leaseId);
          await tx.thirdPartyStatementLease.create({
            data: {
              statementId: statement.id,
              leaseId,
              rentAmount: leaseInfo?.rentAmount ?? null,
              provisionAmount: leaseInfo?.provisionAmount ?? null,
              feeAmount: leaseInfo?.feeAmount ?? null,
              deductionAmount: leaseInfo?.deductionAmount ?? null,
              netAmount: leaseInfo?.netAmount ?? null,
            },
          });
        }
      }

      // Pour les types syndic, créer automatiquement des Charge pour chaque ligne CHARGE
      if (
        (data.type === "APPEL_FONDS" || data.type === "DECOMPTE_CHARGES") &&
        data.buildingId
      ) {
        const chargeLines = data.lines.filter(
          (line) => line.lineType === "CHARGE" && line.categoryId
        );

        for (const line of chargeLines) {
          await tx.charge.create({
            data: {
              societyId,
              buildingId: data.buildingId,
              categoryId: line.categoryId!,
              description: line.label,
              amount: line.amount,
              date: new Date(data.receivedDate),
              periodStart: new Date(data.periodStart),
              periodEnd: new Date(data.periodEnd),
              supplierName: data.thirdPartyName,
              statementId: statement.id,
            },
          });
        }
      }

      return statement;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ThirdPartyStatement",
      entityId: result.id,
      details: {
        type: data.type,
        thirdPartyName: data.thirdPartyName,
        totalAmount: data.totalAmount,
        linesCount: data.lines.length,
        leasesCount: allLeaseIds.length,
      },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");
    revalidatePath("/charges");
    if (data.buildingId) {
      revalidatePath(`/patrimoine/immeubles/${data.buildingId}`);
    }
    for (const lid of allLeaseIds) {
      revalidatePath(`/baux/${lid}`);
    }

    return { success: true, data: { id: result.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createStatement]", error);
    return { success: false, error: "Erreur lors de la création du relevé" };
  }
}

// ─── Liste ───────────────────────────────────────────────────────────


export async function updateStatement(
  societyId: string,
  input: UpdateStatementInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = updateStatementSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, lines, leases: leasesInput, leaseIds, ...data } = parsed.data;

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.status !== "BROUILLON") {
      return { success: false, error: "Seuls les brouillons peuvent être modifiés" };
    }

    // Anti-IDOR : chaque rattachement modifié doit appartenir à la société.
    await assertBuildingInSociety(societyId, data.buildingId);
    await assertContactInSociety(societyId, data.contactId);
    await assertLeasesInSociety(societyId, [
      data.leaseId,
      ...(leaseIds ?? []),
      ...(lines ?? []).map((line) => line.leaseId),
    ]);
    await assertChargeCategoriesInSociety(societyId, (lines ?? []).map((line) => line.categoryId));

    await prisma.$transaction(async (tx) => {
      // Mettre à jour les champs scalaires
      const updateData: Record<string, unknown> = {};
      if (data.type !== undefined) updateData.type = data.type;
      if (data.buildingId !== undefined) updateData.buildingId = data.buildingId;
      if (data.leaseId !== undefined) updateData.leaseId = data.leaseId;
      if (data.thirdPartyName !== undefined) updateData.thirdPartyName = data.thirdPartyName;
      if (data.contactId !== undefined) updateData.contactId = data.contactId;
      if (data.reference !== undefined) updateData.reference = data.reference;
      if (data.periodStart !== undefined) updateData.periodStart = new Date(data.periodStart);
      if (data.periodEnd !== undefined) updateData.periodEnd = new Date(data.periodEnd);
      if (data.periodLabel !== undefined) updateData.periodLabel = data.periodLabel;
      if (data.receivedDate !== undefined) updateData.receivedDate = new Date(data.receivedDate);
      if (data.dueDate !== undefined) updateData.dueDate = data.dueDate ? new Date(data.dueDate) : null;
      if (data.totalAmount !== undefined) updateData.totalAmount = data.totalAmount;
      if (data.netAmount !== undefined) updateData.netAmount = data.netAmount;
      if (data.notes !== undefined) updateData.notes = data.notes;

      await tx.thirdPartyStatement.update({
        where: { id },
        data: updateData,
      });

      // Remplacer les liaisons baux si fournies
      if (leaseIds && leaseIds.length > 0) {
        await tx.thirdPartyStatementLease.deleteMany({ where: { statementId: id } });
        const leasesData = leasesInput ?? [];
        for (const leaseId of leaseIds) {
          const leaseInfo = leasesData.find((l) => l.leaseId === leaseId);
          await tx.thirdPartyStatementLease.create({
            data: {
              statementId: id,
              leaseId,
              rentAmount: leaseInfo?.rentAmount ?? null,
              provisionAmount: leaseInfo?.provisionAmount ?? null,
              feeAmount: leaseInfo?.feeAmount ?? null,
              deductionAmount: leaseInfo?.deductionAmount ?? null,
              netAmount: leaseInfo?.netAmount ?? null,
            },
          });
        }
      }

      // Remplacer les lignes si fournies
      if (lines && lines.length > 0) {
        await tx.charge.deleteMany({ where: { statementId: id } });
        await tx.thirdPartyStatementLine.deleteMany({ where: { statementId: id } });

        for (const line of lines) {
          await tx.thirdPartyStatementLine.create({
            data: {
              statementId: id,
              lineType: line.lineType,
              label: line.label,
              amount: line.amount,
              categoryId: line.categoryId ?? null,
              nature: line.nature ?? null,
              recoverableRate: line.recoverableRate ?? null,
              leaseId: line.leaseId ?? null,
            },
          });
        }

        // Recréer les charges si type syndic
        const stmt = await tx.thirdPartyStatement.findUnique({ where: { id } });
        if (
          stmt &&
          (stmt.type === "APPEL_FONDS" || stmt.type === "DECOMPTE_CHARGES") &&
          stmt.buildingId
        ) {
          const chargeLines = lines.filter(
            (l) => l.lineType === "CHARGE" && l.categoryId
          );
          for (const line of chargeLines) {
            await tx.charge.create({
              data: {
                societyId,
                buildingId: stmt.buildingId,
                categoryId: line.categoryId!,
                description: line.label,
                amount: line.amount,
                date: stmt.receivedDate,
                periodStart: stmt.periodStart,
                periodEnd: stmt.periodEnd,
                supplierName: stmt.thirdPartyName,
                statementId: id,
              },
            });
          }
        }
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: id,
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");
    revalidatePath("/charges");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateStatement]", error);
    return { success: false, error: "Erreur lors de la mise à jour du relevé" };
  }
}

// ─── Validation (BROUILLON → VALIDE) ────────────────────────────────

export async function validateStatement(
  societyId: string,
  statementId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.status !== "BROUILLON") {
      return { success: false, error: "Seuls les brouillons peuvent être validés" };
    }

    await prisma.thirdPartyStatement.update({
      where: { id: statementId },
      data: { status: "VALIDE" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: { statusChange: "BROUILLON → VALIDE" },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[validateStatement]", error);
    return { success: false, error: "Erreur lors de la validation du relevé" };
  }
}

// ─── Enregistrement de paiement (APPEL_FONDS) ───────────────────────

export async function recordStatementPayment(
  societyId: string,
  input: RecordStatementPaymentInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = recordStatementPaymentSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { statementId, amount, paidAt, method, reference } = parsed.data;

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.type !== "APPEL_FONDS") {
      return { success: false, error: "Le paiement ne concerne que les appels de fonds" };
    }

    const newPaidAmount = existing.paidAmount + amount;
    const isFullyPaid = newPaidAmount >= existing.totalAmount;

    await prisma.$transaction(async (tx) => {
      await tx.thirdPartyStatement.update({
        where: { id: statementId },
        data: {
          paidAmount: newPaidAmount,
          paidAt: new Date(paidAt),
          paymentMethod: method ?? null,
          paymentReference: reference ?? null,
          status: isFullyPaid ? "PAYE" : "PARTIELLEMENT_PAYE",
        },
      });

      // Marquer les charges liées comme payées si paiement total
      if (isFullyPaid) {
        await tx.charge.updateMany({
          where: { statementId },
          data: { isPaid: true },
        });
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: {
        action: "PAIEMENT",
        amount,
        newPaidAmount,
        isFullyPaid,
      },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/charges");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[recordStatementPayment]", error);
    return { success: false, error: "Erreur lors de l'enregistrement du paiement" };
  }
}

export async function verifyManagementStatement(
  societyId: string,
  statementId: string
): Promise<ActionResult<{ verification: VerificationResult }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const statement = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
      include: {
        lines: true,
        leases: {
          include: {
            lease: {
              include: {
                chargeProvisions: { where: { isActive: true } },
                lot: { select: { number: true } },
                tenant: { select: { firstName: true, lastName: true, companyName: true } },
              },
            },
          },
        },
        lease: {
          include: {
            chargeProvisions: { where: { isActive: true } },
            lot: { select: { number: true } },
            tenant: { select: { firstName: true, lastName: true, companyName: true } },
          },
        },
      },
    });

    if (!statement) return { success: false, error: "Relevé introuvable" };

    if (statement.type !== "DECOMPTE_GESTION") {
      return { success: false, error: "La vérification ne concerne que les décomptes de gestion" };
    }

    // Construire la liste des baux à vérifier
    const leasesToVerify: LeaseForVerification[] = [];

    if (statement.leases.length > 0) {
      // Multi-baux
      for (const sl of statement.leases) {
        if (sl.lease) leasesToVerify.push(sl.lease as unknown as LeaseForVerification);
      }
    } else if (statement.lease) {
      // Bail unique
      leasesToVerify.push(statement.lease as unknown as LeaseForVerification);
    }

    if (leasesToVerify.length === 0) {
      return { success: false, error: "Aucun bail trouvé pour ce relevé" };
    }

    // Calculer le nombre de mois de la période
    const periodStart = statement.periodStart;
    const periodEnd = statement.periodEnd;
    const months = Math.max(
      1,
      (periodEnd.getFullYear() - periodStart.getFullYear()) * 12 +
        (periodEnd.getMonth() - periodStart.getMonth()) + 1
    );

    // Moteur unique (third-party-statement-shared.ts › verifyStatementLines) :
    // montants attendus de src/lib/management-fees.ts, contrôles de doublon,
    // de cumul et d'exhaustivité, résultats rattachés par identifiant de ligne.
    const { overallStatus, lines: lineResults, byLease } = verifyStatementLines({
      leases: leasesToVerify,
      lines: statement.lines,
      months,
    });

    const verification: VerificationResult = {
      overallStatus,
      lines: lineResults,
      byLease,
      periodMonths: months,
      computedAt: new Date().toISOString(),
    };

    // Sauvegarder les résultats
    await prisma.$transaction(async (tx) => {
      await tx.thirdPartyStatement.update({
        where: { id: statementId },
        data: {
          verificationResult: JSON.parse(JSON.stringify(verification)),
          verificationStatus: overallStatus,
          status: "VERIFIE",
        },
      });

      // Rattachement par identifiant de ligne, jamais par position : en
      // multi-baux, les résultats sont regroupés par bail et leur ordre diffère
      // de celui des lignes du décompte.
      const resultByLineId = new Map(
        lineResults.filter((r) => r.lineId).map((r) => [r.lineId as string, r]),
      );
      for (const line of statement.lines) {
        const lineResult = resultByLineId.get(line.id);
        if (!lineResult) continue;
        await tx.thirdPartyStatementLine.update({
          where: { id: line.id },
          data: {
            expectedAmount: lineResult.expectedAmount,
            verificationStatus: lineResult.verificationStatus,
          },
        });
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: {
        action: "VERIFICATION",
        overallStatus,
        periodMonths: months,
        leasesVerified: leasesToVerify.length,
      },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");

    return { success: true, data: { verification } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[verifyManagementStatement]", error);
    return { success: false, error: "Erreur lors de la vérification du décompte" };
  }
}

// Utilitaire pour vérifier une ligne

export async function reconcileWithStatement(
  societyId: string,
  statementId: string,
  transactionId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    // Charger le décompte avec les baux et leurs factures
    const statement = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
      include: {
        leases: {
          include: {
            lease: {
              include: {
                tenant: true,
              },
            },
          },
        },
        lease: {
          include: { tenant: true },
        },
      },
    });

    if (!statement) return { success: false, error: "Décompte introuvable" };
    if (statement.type !== "DECOMPTE_GESTION") {
      return { success: false, error: "Le rapprochement ne concerne que les décomptes de gestion" };
    }

    const transaction = await prisma.bankTransaction.findFirst({
      where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };

    // Construire la ventilation par bail
    interface LeasePaymentInfo {
      leaseId: string;
      tenantId: string | null;
      netAmount: number;
    }

    const paymentInfos: LeasePaymentInfo[] = [];

    if (statement.leases.length > 0) {
      // Multi-baux : ventiler selon les montants nets par bail
      for (const sl of statement.leases) {
        if (sl.lease && sl.netAmount) {
          paymentInfos.push({
            leaseId: sl.leaseId,
            tenantId: sl.lease.tenantId,
            netAmount: sl.netAmount,
          });
        }
      }
    } else if (statement.lease) {
      // Bail unique
      paymentInfos.push({
        leaseId: statement.leaseId!,
        tenantId: statement.lease.tenantId,
        netAmount: statement.netAmount ?? Math.abs(transaction.amount),
      });
    }

    if (paymentInfos.length === 0) {
      return { success: false, error: "Aucun bail à ventiler pour ce décompte" };
    }

    const statementOutcome = { paymentIds: [] as string[], paidInvoiceIds: [] as string[] };
    await prisma.$transaction(async (tx) => {
      // Verrous avant tout règlement, dans l'ordre des encaissements :
      // transaction bancaire, puis factures visées (triées). Deux rapprochements
      // simultanés du même virement ou de la même facture s'attendent au lieu
      // de créer deux règlements ou de s'interbloquer.
      const lockedTx = await lockBankTransaction(tx, transactionId);
      if (lockedTx.isReconciled) throw new PaymentConflictError("Transaction introuvable ou déjà rapprochée");
      const targets = await Promise.all(
        paymentInfos.map((info) =>
          tx.invoice.findFirst({
            where: {
              societyId,
              leaseId: info.leaseId,
              status: { in: ["ENVOYEE", "PARTIELLEMENT_PAYE"] },
              invoiceType: "APPEL_LOYER",
            },
            orderBy: { dueDate: "asc" },
            select: { id: true },
          }),
        ),
      );
      const lockedInvoiceIds = new Set(targets.filter((t): t is { id: string } => Boolean(t)).map((t) => t.id));
      await lockInvoices(tx, [...lockedInvoiceIds]);

      // Pour chaque bail, trouver la facture d'appel de loyer non payée (relue
      // sous verrou) et créer un paiement
      for (const info of paymentInfos) {
        // Chercher une facture en attente de paiement pour ce bail dans la période
        const invoice = await tx.invoice.findFirst({
          where: {
            societyId,
            leaseId: info.leaseId,
            status: { in: ["ENVOYEE", "PARTIELLEMENT_PAYE"] },
            invoiceType: "APPEL_LOYER",
          },
          orderBy: { dueDate: "asc" },
        });
        // La facture relue doit être l'une de celles verrouillées : sinon (une
        // autre facture a pris sa place entre-temps), refus plutôt qu'un
        // règlement sur une facture non verrouillée.
        if (invoice && !lockedInvoiceIds.has(invoice.id)) {
          throw new PaymentConflictError("Les factures de ce relevé ont changé entre-temps : rechargez la page et recommencez.");
        }

        if (invoice) {
          // Calculer le montant déjà payé
          const paidAgg = await tx.payment.aggregate({
            where: { invoiceId: invoice.id },
            _sum: { amount: true },
          });
          const paidSoFar = paidAgg._sum.amount ?? 0;
          const newTotal = paidSoFar + info.netAmount;
          const targetAmount = invoice.isThirdPartyManaged && invoice.expectedNetAmount
            ? invoice.expectedNetAmount
            : invoice.totalTTC;
          const newStatus = newTotal >= targetAmount - 0.01 ? "PAYE" : "PARTIELLEMENT_PAYE";

          const payment = await tx.payment.create({
            data: {
              invoiceId: invoice.id,
              amount: info.netAmount,
              paidAt: transaction.transactionDate,
              method: "virement",
              reference: transaction.reference ?? statement.reference ?? undefined,
              notes: `Rapprochement décompte ${statement.thirdPartyName} — ${statement.periodLabel ?? ""}`,
              isReconciled: true,
            },
          });

          await tx.invoice.update({
            where: { id: invoice.id },
            data: { status: newStatus },
          });
          // Facture gérée par un tiers soldée par le net : la part gardée par
          // l'agence (loyer moins net) est enregistrée comme encaissée par elle.
          if (newStatus === "PAYE" && invoice.isThirdPartyManaged) {
            await settleAgencyShare(tx, societyId, invoice.id, transaction.transactionDate);
          }
          statementOutcome.paymentIds.push(payment.id);
          if (becamePaid(invoice.status, newStatus)) statementOutcome.paidInvoiceIds.push(invoice.id);

          // Créer le rapprochement bancaire
          await tx.bankReconciliation.create({
            data: {
              transactionId,
              paymentId: payment.id,
              amount: info.netAmount,
              statementId: statement.id,
              isValidated: true,
              validatedAt: new Date(),
              validatedBy: context.userId,
              notes: `Ventilation automatique — ${statement.thirdPartyName}`,
            },
          });
        }
      }

      // Marquer la transaction comme rapprochée
      await tx.bankTransaction.update({
        where: { id: transactionId },
        data: { isReconciled: true },
      });

      // Mettre à jour le décompte
      await tx.thirdPartyStatement.update({
        where: { id: statementId },
        data: {
          paidAmount: Math.abs(transaction.amount),
          paidAt: transaction.transactionDate,
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankReconciliation",
      entityId: transactionId,
      details: {
        statementId,
        action: "reconcile_statement",
        leasesCount: paymentInfos.length,
        totalAmount: Math.abs(transaction.amount),
      },
    });

    // Webhooks (API publique) : après la transaction réussie.
    await emitPaymentOutcome(societyId, statementOutcome);

    revalidatePath("/banque");
    revalidatePath("/releves-gestion");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    // Écriture des honoraires créée avec la part de l'agence (facture soldée).
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithStatement]", error);
    return { success: false, error: "Erreur lors du rapprochement bancaire" };
  }
}

// ─── Marquer conforme (VERIFIE → CONFORME) ─────────────────────────

export async function markStatementConforme(
  societyId: string,
  statementId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.status !== "VERIFIE") {
      return { success: false, error: "Seuls les relevés vérifiés peuvent être marqués conformes" };
    }

    await prisma.thirdPartyStatement.update({
      where: { id: statementId },
      data: { status: "CONFORME" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: { statusChange: "VERIFIE → CONFORME" },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");
    revalidatePath(`/baux`);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[markStatementConforme]", error);
    return { success: false, error: "Erreur lors du marquage conforme" };
  }
}

// ─── Signaler un litige (VERIFIE → LITIGE) ─────────────────────────

export async function markStatementLitige(
  societyId: string,
  statementId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.status !== "VERIFIE") {
      return { success: false, error: "Seuls les relevés vérifiés peuvent être signalés en litige" };
    }

    await prisma.thirdPartyStatement.update({
      where: { id: statementId },
      data: { status: "LITIGE" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: { statusChange: "VERIFIE → LITIGE" },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");
    revalidatePath(`/baux`);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[markStatementLitige]", error);
    return { success: false, error: "Erreur lors du signalement du litige" };
  }
}

// ─── Suppression ─────────────────────────────────────────────────────

export async function deleteStatement(
  societyId: string,
  statementId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "delete" });

    const existing = await prisma.thirdPartyStatement.findFirst({
      where: { id: statementId, societyId },
    });
    if (!existing) return { success: false, error: "Relevé introuvable" };

    if (existing.status !== "BROUILLON") {
      return { success: false, error: "Seuls les brouillons peuvent être supprimés" };
    }

    await prisma.$transaction(async (tx) => {
      await tx.charge.deleteMany({ where: { statementId } });
      await tx.thirdPartyStatementLease.deleteMany({ where: { statementId } });
      await tx.thirdPartyStatementLine.deleteMany({ where: { statementId } });
      await tx.thirdPartyStatement.delete({ where: { id: statementId } });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "ThirdPartyStatement",
      entityId: statementId,
      details: {
        type: existing.type,
        thirdPartyName: existing.thirdPartyName,
        totalAmount: existing.totalAmount,
      },
    });

    revalidatePath("/releves-tiers");
    revalidatePath("/releves-gestion");
    revalidatePath("/charges");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteStatement]", error);
    return { success: false, error: "Erreur lors de la suppression du relevé" };
  }
}
