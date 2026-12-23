"use server";

import { chargeRefusal } from "@/lib/charge-preflight";
import { mobilityWarning } from "@/lib/charge-statement-rules";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { regularizationAmounts, roundMoney } from "@/actions/charge-shared";
import { creditNoteSignError } from "@/lib/credit-note-guards";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { regularizationHolderShares } from "@/lib/regularization-holders";
import { formatDateFr } from "@/lib/paris-date";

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const reg = await prisma.chargeRegularization.findFirst({
      where: { id: regularizationId, societyId },
      include: {
        lease: {
          select: {
            id: true,
            tenantId: true,
            leaseType: true,
            vatApplicable: true,
            vatRate: true,
            startDate: true,
            entryDate: true,
            endDate: true,
            exitDate: true,
            status: true,
            // A89 : titulaires successifs, pour attribuer le solde aux
            // titulaires de la période régularisée et non au titulaire actuel.
            tenantHistories: {
              orderBy: { startDate: "asc" as const },
              select: {
                tenantId: true,
                startDate: true,
                endDate: true,
                tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
              },
            },
            lot: { select: { id: true, building: { select: { id: true } } } },
          },
        },
      },
    });

    if (!reg) return { success: false, error: "Régularisation introuvable" };
    if (reg.lease.leaseType === "MOBILITE") return { success: false, error: mobilityWarning };
    if (!reg.isFinalized) return { success: false, error: "La régularisation doit être finalisée avant de générer une facture" };
    if (roundMoney(reg.balance) === 0) return { success: false, error: "Le solde est nul : aucun document à générer" };

    const isRefund = reg.balance < 0;
    const invoiceType = isRefund ? "AVOIR" : "REGULARISATION_CHARGES";

    // Débiteur ou bénéficiaire = titulaire(s) de la période régularisée (A89),
    // au prorata de leurs jours de titularité sur l'occupation de la période.
    // Une reprise contractuelle des soldes par le cessionnaire n'est pas
    // modélisée : le décompte indique « Titulaire de la période : X ».
    const shares = regularizationHolderShares(reg);
    const label = isRefund
      ? `Régularisation de charges ${reg.fiscalYear} — trop-perçu de provisions`
      : `Régularisation de charges ${reg.fiscalYear}`;

    const prepared = shares.map((share) => ({ share, amounts: regularizationAmounts(share.amount, reg.lease) }));
    // Convention de signe : balance = charges réelles − provisions ; négative → avoir de montant
    // négatif (regularizationAmounts garde le signe). Garde-fou commun des avoirs.
    if (isRefund) {
      for (const { amounts } of prepared) {
        const signError = creditNoteSignError(amounts.totalTTC);
        if (signError) return { success: false, error: signError };
      }
    }

    // A97 (17/12/2026) : deux demandes simultanées créaient deux brouillons.
    // Verrou de ligne sur la régularisation, puis recherche du document
    // existant et création (un document par titulaire, A89) dans la même
    // transaction : la seconde demande attend la première et retrouve son document.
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

      // La preuve externe peut avoir été retirée pendant l’attente du verrou.
      const current = await tx.chargeRegularization.findFirst({
        where: { id: reg.id, societyId, isFinalized: true },
        select: { details: true, lease: { select: { leaseType: true, tenantId: true } } },
      });
      if (!current || current.lease.leaseType !== reg.lease.leaseType || current.lease.tenantId !== reg.lease.tenantId)
        return { refusal: "Décompte ou bail modifié. Actualisez la page." };
      const refusal = await chargeRefusal(tx, societyId, { ...reg, details: current.details }, true);
      if (refusal) return { refusal };
      const createdIds: string[] = [];
      for (const { share, amounts } of prepared) {
        const holderNote = shares.length > 1 || share.tenantId !== reg.lease.tenantId
          ? `Titulaire de la période : ${share.tenantName} (du ${formatDateFr(share.start)} au ${formatDateFr(share.end)}${shares.length > 1 ? `, ${share.days} j. sur ${shares.reduce((s, x) => s + x.days, 0)}` : ""}).`
          : null;
        const refundNote = isRefund
          ? `Régularisation des charges ${reg.fiscalYear} : provisions appelées supérieures aux charges réelles, montant à rembourser au locataire ou à imputer sur sa prochaine échéance.`
          : null;
        const note = [refundNote, holderNote].filter(Boolean).join(" ") || null;

        const invoice = await tx.invoice.create({
          data: {
            societyId,
            tenantId: share.tenantId,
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
            ...(note ? { note } : {}),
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
        createdIds.push(invoice.id);
      }
      return { createdIds };
    });

    if (outcome.refusal) return { success: false, error: outcome.refusal };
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
    const createdIds = outcome.createdIds!;
    const invoice = { id: createdIds[0]! };
    const amounts = prepared[0]!.amounts;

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
        holders: shares.map((h) => ({ tenantId: h.tenantId, amount: h.amount, days: h.days })),
        ...(createdIds.length > 1 ? { invoiceIds: createdIds } : {}),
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