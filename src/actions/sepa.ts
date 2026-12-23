"use server";

import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import { lockInvoices, PaymentConflictError } from "@/lib/payment-locks";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { createSepaMandateForTenant, createPayment, cancelMandate } from "@/lib/gocardless-sepa";
import { createSepaMandateSchema, createSepaPaymentSchema } from "@/validations/sepa";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

// ── Créer un mandat SEPA pour un locataire ──────────────────

export async function createSepaMandate(
  societyId: string,
  tenantId: string,
  input: unknown
): Promise<ActionResult<{ id: string; mandateReference: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = createSepaMandateSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const tenant = await prisma.tenant.findFirst({ where: { id: tenantId, societyId } });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    const givenName = tenant.firstName ?? tenant.legalRepName ?? "";
    const familyName = tenant.lastName ?? tenant.companyName ?? "";
    const email = tenant.email ?? "";

    if (!email) return { success: false, error: "Le locataire n'a pas d'email" };

    const result = await createSepaMandateForTenant({
      iban: parsed.data.iban,
      accountHolderName: parsed.data.accountHolderName,
      email,
      givenName,
      familyName,
      companyName: tenant.companyName ?? undefined,
    });

    const mandate = await prisma.sepaMandate.create({
      data: {
        societyId,
        tenantId,
        gocardlessId: result.mandateId,
        status: "ACTIVE",
        ibanLast4: result.ibanLast4,
        bankName: result.bankName,
        mandateReference: result.mandateReference,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "SepaMandate",
      entityId: mandate.id,
      details: { tenantId, gocardlessId: result.mandateId },
    });

    revalidatePath(`/locataires/${tenantId}`);
    return { success: true, data: { id: mandate.id, mandateReference: result.mandateReference } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createSepaMandate]", error);
    return { success: false, error: "Erreur lors de la création du mandat SEPA" };
  }
}

// ── Déclencher un prélèvement pour une facture ──────────────

export async function triggerSepaPayment(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ paymentId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const parsed = createSepaPaymentSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const mandate = await prisma.sepaMandate.findFirst({
      where: { id: parsed.data.mandateId, societyId },
    });
    if (!mandate) return { success: false, error: "Mandat introuvable" };
    if (mandate.status !== "ACTIVE") return { success: false, error: "Mandat non actif" };

    // Réservation sous verrou (anomalie A01, 17/12/2026) : la facture est
    // verrouillée, le reste dû et l'absence de prélèvement en cours sont relus
    // sous verrou, puis la facture passe en PENDING_SUBMISSION avant tout appel
    // à GoCardless. Deux demandes simultanées sont sérialisées : la seconde voit
    // la réservation de la première et est refusée.
    const claim = await prisma.$transaction(async (tx) => {
      await lockInvoices(tx, [parsed.data.invoiceId]);
      const invoice = await tx.invoice.findFirst({
        where: { id: parsed.data.invoiceId, societyId },
        include: { payments: INVOICE_REMAINING_DUE_SELECT.payments, creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes },
      });
      if (!invoice) throw new PaymentConflictError("Facture introuvable");
      // Une quittance n'a plus de paiement propre (15/12/2026) : son reste dû apparent n'est pas une dette.
      if (invoice.invoiceType === "QUITTANCE" || invoice.invoiceType === "AVOIR") {
        throw new PaymentConflictError("Une quittance ou un avoir ne peut pas être prélevé");
      }
      // Le mandat doit être celui du locataire facturé : on ne prélève jamais
      // le compte d'un autre locataire pour régler cette facture.
      if (mandate.tenantId !== invoice.tenantId) {
        throw new PaymentConflictError("Le mandat n'appartient pas au locataire de la facture");
      }
      if (invoice.sepaStatus === "PENDING_SUBMISSION" || invoice.sepaStatus === "SUBMITTED") {
        throw new PaymentConflictError("Un prélèvement est déjà en cours pour cette facture.");
      }
      // Le montant prélevé ne peut pas dépasser le reste dû.
      const remainingDue = invoiceRemainingDue(invoice, { basis: "locataire" });
      if (remainingDue <= 0) throw new PaymentConflictError("Cette facture est déjà réglée");
      const amountEuros = parsed.data.amount ?? remainingDue;
      if (amountEuros > remainingDue + 0.005) {
        throw new PaymentConflictError("Le montant dépasse le reste dû sur la facture");
      }
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { sepaStatus: "PENDING_SUBMISSION", sepaPaymentId: null },
      });
      return {
        invoice,
        amountEuros,
        previous: { sepaStatus: invoice.sepaStatus ?? null, sepaPaymentId: invoice.sepaPaymentId ?? null },
      };
    });
    const { invoice, amountEuros } = claim;

    let payment: { id: string };
    try {
      payment = await createPayment({
        mandateId: mandate.gocardlessId,
        amountEuros,
        description: parsed.data.description ?? `Facture ${invoice.invoiceNumber}`,
        chargeDate: parsed.data.chargeDate,
      });
    } catch (error) {
      // GoCardless a refusé : la réservation est levée, l'état antérieur rétabli.
      await prisma.invoice.update({ where: { id: invoice.id }, data: claim.previous });
      throw error;
    }

    await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        sepaPaymentId: payment.id,
        sepaStatus: "PENDING_SUBMISSION",
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoice.id,
      details: { action: "sepa_payment_triggered", paymentId: payment.id },
    });

    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { paymentId: payment.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    console.error("[triggerSepaPayment]", error);
    return { success: false, error: "Erreur lors du déclenchement du prélèvement" };
  }
}

// ── Annuler un mandat ───────────────────────────────────────

export async function cancelSepaMandate(
  societyId: string,
  mandateId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "banque", permission: "write" });

    const mandate = await prisma.sepaMandate.findFirst({
      where: { id: mandateId, societyId },
    });
    if (!mandate) return { success: false, error: "Mandat introuvable" };

    await cancelMandate(mandate.gocardlessId);

    await prisma.sepaMandate.update({
      where: { id: mandate.id },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SepaMandate",
      entityId: mandate.id,
      details: { action: "cancelled" },
    });

    revalidatePath(`/locataires`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelSepaMandate]", error);
    return { success: false, error: "Erreur lors de l'annulation du mandat" };
  }
}

// ── Lister les mandats d'un locataire ──────────────────────

export async function getSepaMandates(
  societyId: string,
  tenantId: string
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" });
  if (!context) return null;

  return prisma.sepaMandate.findMany({
    where: { societyId, tenantId },
    orderBy: { createdAt: "desc" },
  });
}
