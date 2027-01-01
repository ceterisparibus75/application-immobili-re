import { archivePdf } from "@/lib/pdf-archive";
import { resolveLogoStoragePath } from "@/lib/logo-path";
// Génération et envoi des quittances — module serveur interne.
// Volontairement hors "use server" : ces fonctions n'ont pas de contrôle
// d'accès propre et ne doivent pas être exposées comme Server Actions.
// Les appelants (recordPayment, rapprochement bancaire, rattrapages) vérifient
// la société et le rôle avant de les appeler.

import { prisma } from "@/lib/prisma";
import { roundCents, roundInvoiceLines } from "@/lib/invoice-rounding";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { decrypt } from "@/lib/encryption";
import { buildStorageFileName } from "@/lib/storage-path";
import { logNonBlocking } from "@/lib/non-blocking-log";
import { env } from "@/lib/env";
import { getNextReceiptNumber } from "@/actions/invoice-shared";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { loadReceiptPayments, receiptPaidAt } from "@/lib/receipt-payments";
import { AGENCY_QUITTANCE_REFUSAL } from "@/lib/agency-payment";

/**
 * Génère automatiquement une quittance depuis un appel de loyer payé,
 * envoie par email et dépose dans l'espace locataire.
 * Appelée après un rapprochement bancaire réussi.
 *
 * Fonction serveur interne (hors "use server") : aucun contrôle d'accès ici,
 * l'appelant doit avoir vérifié la société et le rôle de l'utilisateur.
 */
export async function generateAndSendQuittance(
  societyId: string,
  paidInvoiceId: string,
  paymentDate: Date,
  /**
   * Utilisateur à l'origine du paiement (journal d'audit). Toujours un vrai
   * `User.id` ou rien : l'ancien `"system"` violait `AuditLog_userId_fkey` et
   * l'envoi automatique n'était jamais journalisé (rapprochement, 15/12/2026).
   */
  actorUserId?: string,
  archiveTargetId?: string
): Promise<ActionResult<{ quittanceId: string }>> {
  try {
    const paidInvoice = await prisma.invoice.findFirst({
      where: { id: paidInvoiceId, societyId },
      include: {
        lines: true,
        tenant: true,
        lease: { select: { id: true, lot: { select: { number: true, building: { select: { name: true, addressLine1: true } } } } } },
        payments: { orderBy: { paidAt: "asc" } },
        society: true,
      },
    });
    if (!paidInvoice) return { success: false, error: "Facture introuvable" };
    if (paidInvoice.invoiceType !== "APPEL_LOYER") return { success: false, error: "Seuls les appels de loyer génèrent des quittances" };
    // Une quittance atteste un paiement : jamais sur un appel de loyer non soldé.
    if (paidInvoice.status !== "PAYE" || paidInvoice.payments.length === 0) {
      return { success: false, error: "La quittance ne peut être émise que pour un loyer entièrement payé" };
    }
    // Loyer encaissé par l'agence de gestion : la quittance relève de l'agence,
    // mandataire du bailleur (règle : src/lib/agency-payment.ts).
    if (paidInvoice.payments.some((p) => p.collectedByAgency)) {
      return { success: false, error: AGENCY_QUITTANCE_REFUSAL };
    }

    // Lignes reprises de l'appel de loyer, arrondies au centime ; totaux = somme
    // des lignes (règle unique A287) : la quittance porte 929,03 €, jamais 929,028 €.
    const receiptAmounts = roundInvoiceLines(paidInvoice.lines.map((l) => ({
      label: l.label,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      vatRate: l.vatRate,
      totalHT: l.totalHT,
      totalVAT: l.totalVAT,
      totalTTC: l.totalTTC,
    })));
    const receiptTotals = paidInvoice.lines.length > 0
      ? receiptAmounts.totals
      : { totalHT: roundCents(paidInvoice.totalHT), totalVAT: roundCents(paidInvoice.totalVAT), totalTTC: roundCents(paidInvoice.totalTTC) };

    // Même clé que la recherche, y compris pour un bail ou des dates absents.
    // Le verrou PostgreSQL est partagé entre processus et libéré au commit.
    const { leaseId, tenantId, periodStart, periodEnd } = paidInvoice;
    const key = JSON.stringify(["QUITTANCE", societyId, leaseId, tenantId, periodStart, periodEnd]);
    const quittance = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
      const existing = await tx.invoice.findFirst({
        where: {
          societyId, leaseId: leaseId ?? null, tenantId, periodStart, periodEnd,
          invoiceType: "QUITTANCE", status: { notIn: ["BROUILLON", "ANNULEE"] },
        },
        select: { id: true, fileUrl: true, sentAt: true, updatedAt: true },
      });
      // Une reprise ciblée ne bascule jamais sur la création ou l’envoi.
      if (archiveTargetId !== undefined) {
        const scope = { societyId, leaseId, tenantId, periodStart, periodEnd };
        if (!leaseId || !periodStart || !periodEnd || !existing || existing.id !== archiveTargetId ||
            await tx.invoice.count({ where: { ...scope, invoiceType: "QUITTANCE",
              status: { notIn: ["BROUILLON", "ANNULEE"] } } }) !== 1 ||
            await tx.invoice.count({ where: { ...scope, invoiceType: "APPEL_LOYER", status: "PAYE" } }) !== 1 ||
            !await tx.invoice.findFirst({ where: { ...scope, id: paidInvoiceId, invoiceType: "APPEL_LOYER",
              status: "PAYE", updatedAt: paidInvoice.updatedAt, payments: {
                some: { amount: { gt: 0 } }, none: { collectedByAgency: true },
              } }, select: { id: true } }) ||
            await tx.emailDeliveryProof.findFirst({ where: { societyId, invoiceId: archiveTargetId }, select: { id: true } })
        ) return null;
      }
      if (existing) {
        // Laisser finir le dépôt en cours. Après interruption, une seule
        // reprise peut réserver le PDF manquant, sans relancer le courriel.
        const staleBefore = new Date(Date.now() - 15 * 60_000);
        if (existing.fileUrl === null && !existing.sentAt && existing.updatedAt < staleBefore) {
          const claim = await tx.invoice.updateMany({
            where: {
              societyId, id: existing.id, invoiceType: "QUITTANCE",
              status: { notIn: ["BROUILLON", "ANNULEE"] },
              fileUrl: null, sentAt: null, updatedAt: existing.updatedAt,
              ...(archiveTargetId !== undefined && { status: "PAYE" as const, resendEmailId: null,
                totalTTC: receiptTotals.totalTTC, leaseId, tenantId, periodStart, periodEnd }),
            },
            data: { updatedAt: new Date() },
          });
          if (claim.count === 1) return { id: existing.id, mode: "archive" as const };
        }
        return { id: existing.id, mode: "reuse" as const };
      }
      const invoiceNumber = await getNextReceiptNumber(societyId, tx);
      const created = await tx.invoice.create({
        data: {
          societyId,
          tenantId: paidInvoice.tenantId,
          leaseId: paidInvoice.leaseId,
          invoiceNumber,
          invoiceType: "QUITTANCE",
          // Reçu d'un loyer soldé : PAYE dès la création, SANS paiement propre
          // (décision du 15/12/2026) — montant et règlements se lisent sur l'appel
          // de loyer constaté (src/lib/receipt-payments.ts). `dueDate` garde la
          // date de règlement constatée.
          status: "PAYE",
          issueDate: new Date(),
          dueDate: paymentDate,
          periodStart: paidInvoice.periodStart,
          periodEnd: paidInvoice.periodEnd,
          ...receiptTotals,
          lines: { create: receiptAmounts.lines },
        },
      });
      return { id: created.id, mode: "send" as const };
    }, { isolationLevel: "ReadCommitted" });

    if (!quittance || (archiveTargetId !== undefined && quittance.mode !== "archive")) {
      return { success: false, error: "Reprise suspendue, contrôlez la quittance et les envois." };
    }
    if (quittance.mode === "reuse") return { success: true, data: { quittanceId: quittance.id } };

    // Aucune écriture comptable pour une quittance : c'est un reçu. Le produit
    // est constaté à la validation de l'appel de loyer (audit du 14/12/2026, B1).

    // Attendu (et non plus lancé sans await) : sur Vercel, une promesse
    // orpheline est gelée dès la fin de la requête et l'email ne part jamais.
    // Les appelants planifient cette fonction via runAfterResponse().
    await generateQuittancePdfAndSend(societyId, quittance.id, actorUserId, quittance.mode === "archive");

    if (archiveTargetId !== undefined && !await prisma.invoice.findFirst({
      where: { societyId, id: archiveTargetId, invoiceType: "QUITTANCE", fileUrl: { not: null } }, select: { id: true },
    })) return { success: false, error: "Dépôt du PDF non confirmé" };
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    if (paidInvoice.tenantId) {
      revalidatePath(`/locataires/${paidInvoice.tenantId}`);
    }

    return { success: true, data: { quittanceId: quittance.id } };
  } catch (error) {
    console.error("[generateAndSendQuittance]", error);
    return { success: false, error: "Erreur lors de la génération de la quittance" };
  }
}

/**
 * Génère le PDF de la quittance, l'envoie par email et le dépose dans Supabase.
 * Exécuté en arrière-plan (non bloquant pour le rapprochement).
 */
async function generateQuittancePdfAndSend(
  societyId: string,
  quittanceId: string,
  actorUserId?: string, archiveOnly = false
) {
  const { renderToBuffer } = await import("@react-pdf/renderer");
  const { InvoicePdf } = await import("@/lib/invoice-pdf");
  const { sendReceiptEmail } = await import("@/lib/email");
  const { getAllEmailCopyBcc } = await import("@/lib/email-copy");
  const { createClient } = await import("@supabase/supabase-js");
  const React = (await import("react")).default;

  const quittance = await prisma.invoice.findFirst({
    where: { id: quittanceId, societyId, invoiceType: "QUITTANCE" },
    include: {
      lines: true,
      society: true,
      tenant: true,
      lease: { select: { lot: { select: { number: true, building: { select: { name: true, addressLine1: true } } } } } },
    },
  });
  if (!quittance) return;

  const soc = quittance.society;
  const tenant = quittance.tenant;
  const to = tenant.billingEmail || tenant.email;

  // Règlements de l'appel de loyer constaté (plus de paiement propre, 15/12/2026).
  const payments = await loadReceiptPayments({ ...quittance, societyId });

  let iban: string | null = null;
  let bic: string | null = null;
  try {
    if (soc?.ibanEncrypted) iban = decrypt(soc.ibanEncrypted);
    if (soc?.bicEncrypted) bic = decrypt(soc.bicEncrypted);
  } catch (e) { logNonBlocking("invoice-lifecycle.decryptBank", e); }

  let logoSignedUrl: string | null = null;
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const supabase = url && key ? createClient(url, key) : null;
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

  if (soc?.logoUrl && resolveLogoStoragePath(soc.logoUrl, societyId) && supabase) {
    try {
      const cleanPath = soc.logoUrl.replace(/\.\.\//g, "").replace(/^\//, "");
      let storagePath = cleanPath;
      if (cleanPath.startsWith("http")) {
        const m = cleanPath.match(/\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/);
        storagePath = m ? m[1] : "";
      }
      if (storagePath) {
        const { data: blob } = await supabase.storage.from(bucket).download(storagePath);
        if (blob) {
          const ab = await blob.arrayBuffer();
          const b64 = Buffer.from(ab).toString("base64");
          const mime = /\.png$/i.test(storagePath) ? "image/png" : "image/jpeg";
          logoSignedUrl = `data:${mime};base64,${b64}`;
        }
      }
    } catch (e) { logNonBlocking("invoice-lifecycle.fetchLogo", e); }
  }

  const tenantName = tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "—")
    : (`${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—");
  const tenantAddress = tenant.entityType === "PERSONNE_MORALE"
    ? tenant.companyAddress
    : tenant.personalAddress;

  const pdfData = {
    invoiceNumber: quittance.invoiceNumber!,
    invoiceType: "QUITTANCE",
    issueDate: quittance.issueDate.toISOString(),
    dueDate: quittance.dueDate.toISOString(),
    periodStart: quittance.periodStart?.toISOString() ?? null,
    periodEnd: quittance.periodEnd?.toISOString() ?? null,
    totalHT: quittance.totalHT,
    totalVAT: quittance.totalVAT,
    totalTTC: quittance.totalTTC,
    previousBalance: 0,
    isAvoir: false,
    society: soc ? {
      name: soc.name, addressLine1: soc.addressLine1, postalCode: soc.postalCode,
      city: soc.city, country: soc.country, phone: soc.phone, siret: soc.siret,
      vatNumber: soc.vatNumber, legalForm: soc.legalForm, shareCapital: soc.shareCapital,
      bankName: soc.bankName, vatRegime: soc.vatRegime, legalMentions: soc.legalMentions,
      signatoryName: soc.signatoryName, logoSignedUrl, iban, bic, email: soc.email ?? null,
    } : null,
    tenant: { name: tenantName, address: tenantAddress ?? null, email: to ?? null },
    lotLabel: quittance.lease?.lot
      ? `${quittance.lease.lot.building.name} - Lot ${quittance.lease.lot.number}`
      : null,
    lines: quittance.lines.map((l) => ({
      label: l.label, lotNumber: null, totalHT: l.totalHT, vatRate: l.vatRate, totalTTC: l.totalTTC,
    })),
    payments: payments.map((p) => ({
      paidAt: p.paidAt.toISOString(), method: p.method ?? null, amount: p.amount,
    })),
    creditNoteForNumber: null,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfBuffer = await renderToBuffer(React.createElement(InvoicePdf, { data: pdfData }) as any);

  const period = quittance.periodStart
    ? new Date(quittance.periodStart).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })
    : new Date(quittance.issueDate).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  // Même nomenclature que les factures (route /api/invoices/[id]/pdf) :
  // {numéro}_{nom-immeuble-ou-adresse}_{locataire}_{MM-YYYY}.pdf
  const buildingName =
    quittance.lease?.lot?.building?.name ??
    quittance.lease?.lot?.building?.addressLine1 ??
    "";
  const periodDate = quittance.periodStart
    ? new Date(quittance.periodStart)
    : new Date(quittance.issueDate);
  const periodFile = `${String(periodDate.getMonth() + 1).padStart(2, "0")}-${periodDate.getFullYear()}`;
  const pdfFileName = buildStorageFileName(
    [quittance.invoiceNumber, buildingName, tenantName, periodFile],
    "pdf",
    "quittance"
  );

  const { path, sha256 } = await archivePdf(supabase, bucket, quittance, pdfBuffer, pdfFileName, "generation");
  if (!to || archiveOnly) return;
  const { getMandataireBccEmails } = await import("@/lib/tenant-email-routing");
  const [internalBcc, mandataireBcc] = await Promise.all([
    getAllEmailCopyBcc(societyId),
    getMandataireBccEmails(quittance.tenantId, "quittance", [to]),
  ]);
  const bcc = [
    ...(Array.isArray(internalBcc) ? internalBcc : internalBcc ? [internalBcc] : []),
    ...mandataireBcc,
  ];
  // proofContext.societyId permet à resolveFrom() d'utiliser le sender société
  // vérifié (ou unified sender de l'admin) au lieu du fallback noreply@mygestia.
  // Aligne le comportement des quittances sur celui des factures.
  const result = await sendReceiptEmail({
    to,
    tenantName,
    invoiceRef: quittance.invoiceNumber!,
    amount: quittance.totalTTC,
    period,
    paidAt: (receiptPaidAt(payments) ?? new Date()).toLocaleDateString("fr-FR"),
    societyName: soc?.name ?? "",
    pdfAttachment: { filename: pdfFileName, content: pdfBuffer, storagePath: path },
    bcc,
    proofContext: {
      societyId,
      entityType: "Invoice",
      entityId: quittance.id,
      tenantId: quittance.tenantId,
      leaseId: quittance.leaseId ?? undefined,
      invoiceId: quittance.id,
    },
  });

  if (!result.success) throw new Error("Quittance archivée, envoi échoué");
  await prisma.invoice.update({ where: { id: quittanceId, societyId },
    data: { sentAt: new Date(), sentBy: to } });

  await createAuditLog({
    societyId,
    // Envoi automatique : l'utilisateur dont l'action a soldé le loyer, sinon
    // aucun (userId null). Jamais un identifiant fictif (clé étrangère vers User).
    userId: actorUserId,
    action: "SEND_EMAIL",
    entity: "Invoice",
    entityId: quittanceId,
    details: { storagePath: path, sha256, proofId: result.proofId ?? null, to, invoiceNumber: quittance.invoiceNumber, type: "AUTO_QUITTANCE", source: "automatique" },
  });
}
