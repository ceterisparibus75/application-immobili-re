"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { regularizationAmounts, roundMoney } from "@/actions/charge-shared";
import { creditNoteSignError } from "@/lib/credit-note-guards";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

/**
 * Génère le document issu d'une régularisation finalisée :
 *  - solde positif → facture de régularisation (complément dû) ;
 *  - solde négatif → avoir (trop-perçu de provisions à rembourser ou imputer),
 *    sans facture d'origine : rien n'est lettré automatiquement à sa validation.
 * Les deux sont créés en BROUILLON, sans numéro (attribué à la validation).
 */
export async function generateInvoiceFromRegularization(
  societyId: string,
  regularizationId: string
): Promise<ActionResult<{ invoiceId: string; invoiceType: "REGULARISATION_CHARGES" | "AVOIR"; alreadyExists?: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const reg = await prisma.chargeRegularization.findFirst({
      where: { id: regularizationId, societyId },
      include: {
        lease: {
          select: {
            id: true,
            tenantId: true,
            vatApplicable: true,
            vatRate: true,
            lot: { select: { id: true, building: { select: { id: true } } } },
          },
        },
      },
    });

    if (!reg) return { success: false, error: "Régularisation introuvable" };
    if (!reg.isFinalized) return { success: false, error: "La régularisation doit être finalisée avant de générer une facture" };
    if (roundMoney(reg.balance) === 0) return { success: false, error: "Le solde est nul : aucun document à générer" };

    const isRefund = reg.balance < 0;
    const invoiceType = isRefund ? "AVOIR" : "REGULARISATION_CHARGES";

    const amounts = regularizationAmounts(reg.balance, reg.lease);
    // Convention de signe : balance = charges réelles − provisions ; négative → avoir de montant
    // négatif (regularizationAmounts garde le signe). Garde-fou commun des avoirs.
    if (isRefund) {
      const signError = creditNoteSignError(amounts.totalTTC);
      if (signError) return { success: false, error: signError };
    }
    const label = isRefund
      ? `Régularisation de charges ${reg.fiscalYear} — trop-perçu de provisions`
      : `Régularisation de charges ${reg.fiscalYear}`;

    // A97 (17/12/2026) : deux demandes simultanées créaient deux brouillons.
    // Verrou de ligne sur la régularisation, puis recherche du document
    // existant et création dans la même transaction : la seconde demande
    // attend la première et retrouve son document.
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ChargeRegularization" WHERE "id" = ${reg.id} FOR UPDATE`;
      const existing = await tx.invoice.findFirst({
        where: {
          societyId,
          leaseId: reg.leaseId,
          periodStart: reg.periodStart,
          periodEnd: reg.periodEnd,
          status: { not: "ANNULEE" },
          OR: [
            { invoiceType: "REGULARISATION_CHARGES" },
            { invoiceType: "AVOIR", creditNoteForId: null, note: { startsWith: "Régularisation des charges" } },
          ],
        },
        select: { id: true, invoiceType: true },
      });
      if (existing) return { existing };

      const invoice = await tx.invoice.create({
        data: {
          societyId,
          tenantId: reg.lease.tenantId,
          leaseId: reg.leaseId,
          invoiceType,
          status: "BROUILLON",
          issueDate: new Date(),
          dueDate: new Date(),
          periodStart: reg.periodStart,
          periodEnd: reg.periodEnd,
          totalHT: amounts.totalHT,
          totalVAT: amounts.totalVAT,
          totalTTC: amounts.totalTTC,
          ...(isRefund
            ? { note: `Régularisation des charges ${reg.fiscalYear} : provisions appelées supérieures aux charges réelles, montant à rembourser au locataire ou à imputer sur sa prochaine échéance.` }
            : {}),
          lines: {
            create: [
              {
                label,
                quantity: 1,
                unitPrice: amounts.totalHT,
                vatRate: amounts.vatRate,
                totalHT: amounts.totalHT,
                totalVAT: amounts.totalVAT,
                totalTTC: amounts.totalTTC,
              },
            ],
          },
        },
      });
      return { created: invoice };
    });

    if ("existing" in outcome && outcome.existing) {
      const existing = outcome.existing;
      const existingType = existing.invoiceType === "AVOIR" ? "AVOIR" : "REGULARISATION_CHARGES";
      return {
        success: false,
        error: existingType === "AVOIR"
          ? "Un avoir de régularisation existe déjà pour cette période : ouverture du document existant."
          : "Une facture de régularisation existe déjà pour cette période : ouverture du document existant.",
        data: { invoiceId: existing.id, invoiceType: existingType, alreadyExists: true },
      };
    }
    const invoice = outcome.created!;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: invoice.id,
      details: {
        event: isRefund ? "REGULARISATION_CREDIT_NOTE_GENERATED" : "REGULARISATION_INVOICE_GENERATED",
        regularizationId,
        invoiceType,
        balance: reg.balance,
        vatRate: amounts.vatRate,
        fiscalYear: reg.fiscalYear,
      },
    });

    revalidatePath("/charges/comptes-rendus");
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { invoiceId: invoice.id, invoiceType } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[generateInvoiceFromRegularization]", error);
    return { success: false, error: "Erreur lors de la génération de la facture" };
  }
}