import { emissionClearance, HOLD } from "@/lib/invoice-clearance";
import { invoiceRentRefusal } from "@/lib/rent-issue-check";
import { archivePdf, PdfReservationConflict } from "@/lib/pdf-archive";
import { resolveLogoStoragePath } from "@/lib/logo-path";
import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";
import { NextRequest, NextResponse } from "next/server";
import { loadReceiptPayments, receiptPaidAt } from "@/lib/receipt-payments";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { resolveInvoicePreviousBalance } from "@/lib/tenant-balances";
import { prisma } from "@/lib/prisma";
import { resolveInvoiceBankDetails } from "@/lib/invoice-bank-details";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdf } from "@/lib/invoice-pdf";
import { tenantSiren } from "@/lib/einvoicing-data";
import { createClient } from "@supabase/supabase-js";
import { createAuditLog } from "@/lib/audit";
import { sendInvoiceEmail, sendReceiptEmail } from "@/lib/email";
import * as nodePath from "path";
import { getAllEmailCopyBcc } from "@/lib/email-copy";
import { getMandataireBccEmails } from "@/lib/tenant-email-routing";
import { env } from "@/lib/env";
import { buildStorageFileName } from "@/lib/storage-path";
import React from "react";
import { emailQuotaResponse } from "@/lib/email-quota";

export const maxDuration = 60;

const STORAGE_BUCKET = "documents";

function getSupabaseClient() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

const TYPE_LABELS: Record<string, string> = {
  APPEL_LOYER: "votre appel de loyers",
  QUITTANCE: "votre quittance de loyer",
  REGULARISATION_CHARGES: "votre régularisation de charges",
  REFACTURATION: "votre refacturation",
  AVOIR: "votre avoir",
};

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "write" }, minRole: "COMPTABLE" });
    if (routeContext instanceof NextResponse) {
      if (routeContext.status === 400) {
        return NextResponse.json({ error: { code: "NO_SOCIETY", message: "Société non sélectionnée" } }, { status: 400 });
      }
      if (routeContext.status === 403) {
        return NextResponse.json({ error: { code: "FORBIDDEN", message: "Accès refusé" } }, { status: 403 });
      }
      return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non authentifie" } }, { status: 401 });
    }
    const context = routeContext;

    const { id } = await params;

    const invoice = await prisma.invoice.findFirst({
      where: { id, societyId: context.societyId },
      include: {
        society: true,
        tenant: true,
        lines: true,
        payments: { orderBy: { paidAt: "asc" } },
        creditNoteFor: { select: { invoiceNumber: true, issueDate: true } },
        lease: { select: { id: true, updatedAt:true, leaseType: true, lot: { select: { id: true, number: true, building: { select: { name: true, addressLine1: true } } } } } },
      },
    });
    if (!invoice)
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Facture introuvable" } }, { status: 404 });

    if (invoice.status === "ANNULEE")
      return NextResponse.json({ error: { code: "INVALID_STATUS", message: "Facture annulée" } }, { status: 409 });
    if (invoice.status === "BROUILLON" || !invoice.invoiceNumber)
      return NextResponse.json({ error: { code: "INVALID_STATUS", message: "Impossible d'envoyer une facture en brouillon. Veuillez d'abord la valider." } }, { status: 400 });

    if (invoice.invoiceType === "APPEL_LOYER") {
      const message = await invoiceRentRefusal(prisma, context.societyId, id);
      if (message) return NextResponse.json({ error: { code: "RENT_MISMATCH", message } }, { status: 409 });
    }
    const to = invoice.tenant.billingEmail || invoice.tenant.email;
    if (!to)
      return NextResponse.json({ error: { code: "NO_EMAIL", message: "Le locataire n'a pas d'adresse email" } }, { status: 400 });

    if (unsafeInvoiceText(invoice)) return NextResponse.json({ error: { code: "BANK_TEXT", message: BANK_TEXT_ERROR } }, { status: 409 });
    const soc = invoice.society;

    // Coordonnées bancaires (substitution usufruitier si démembrement)
    const clearance = await emissionClearance(context.societyId,id,undefined,invoice);
    if (!clearance) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    const bankDetails = await resolveInvoiceBankDetails(
      context.societyId,
      {
        ibanEncrypted: soc?.ibanEncrypted ?? null,
        bicEncrypted: soc?.bicEncrypted ?? null,
        bankName: soc?.bankName ?? null,
      },
      invoice.lease?.lot?.id ?? null,
      invoice.issueDate,
    );
    const iban = bankDetails.iban;
    const bic = bankDetails.bic;

    // Logo societe (base64)
    let logoSignedUrl: string | null = null;
    const supabase = getSupabaseClient();
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? STORAGE_BUCKET;
    if (soc?.logoUrl && resolveLogoStoragePath(soc.logoUrl, context.societyId)) {
      try {
        // Sanitize path: decode URL-encoded chars, normalize with posix to collapse all traversals
        let decoded = soc.logoUrl;
        try { decoded = decodeURIComponent(decoded); decoded = decodeURIComponent(decoded); } catch { /* ignore */ }
        const normalized = nodePath.posix.normalize(decoded.replace(/\0/g, "")).replace(/^\/+/, "");
        if (normalized.startsWith("..")) { throw new Error("Path traversal detected"); }
        const cleanPath = normalized;
        let storagePath = cleanPath;
        if (cleanPath.startsWith("http")) {
          const m = cleanPath.match(/\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/);
          storagePath = m ? m[1] : "";
        }
        if (storagePath && supabase) {
          const { data: blob } = await supabase.storage.from(bucket).download(storagePath);
          if (blob) {
            const ab = await blob.arrayBuffer();
            const b64 = Buffer.from(ab).toString("base64");
            const mime = /\.png$/i.test(storagePath) ? "image/png" : "image/jpeg";
            logoSignedUrl = `data:${mime};base64,${b64}`;
          }
        }
      } catch { /* non bloquant */ }
    }

    const tenantName =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? (invoice.tenant.companyName ?? "---")
        : (`${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "---");

    const tenantAddress =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? invoice.tenant.companyAddress
        : invoice.tenant.personalAddress;

    // Premier envoi : solde du compte locataire du jour, figé ensuite sur la
    // facture. Renvoi : on reprend le solde figé pour envoyer le même document.
    const previousBalance = await resolveInvoicePreviousBalance(context.societyId, invoice);
    const snapshotPreviousBalance = !invoice.sentAt && invoice.previousBalanceSnapshot === null;

    // Quittance : règlements lus sur l'appel de loyer constaté, jamais sur un paiement
    // propre (décision du 15/12/2026, src/lib/receipt-payments.ts).
    const printedPayments = invoice.invoiceType === "QUITTANCE"
      ? await loadReceiptPayments(invoice)
      : invoice.payments;

    const pdfData = {
      invoiceNumber: invoice.invoiceNumber,
      reviewedPayment: clearance?.mode,
      invoiceType: invoice.invoiceType,
      issueDate: invoice.issueDate.toISOString(),
      dueDate: invoice.dueDate.toISOString(),
      periodStart: invoice.periodStart?.toISOString() ?? null,
      periodEnd: invoice.periodEnd?.toISOString() ?? null,
      totalHT: invoice.totalHT,
      totalVAT: invoice.totalVAT,
      totalTTC: invoice.totalTTC,
      previousBalance,
      isAvoir: invoice.invoiceType === "AVOIR",
      leaseType: invoice.lease?.leaseType ?? null,
      society: soc ? {
        name: soc.name,
        addressLine1: soc.addressLine1,
        postalCode: soc.postalCode,
        city: soc.city,
        country: soc.country,
        phone: soc.phone,
        siret: soc.siret,
        vatNumber: soc.vatNumber,
        legalForm: soc.legalForm,
        shareCapital: soc.shareCapital,
        bankName: soc.bankName,
        vatRegime: soc.vatRegime,
        legalMentions: soc.legalMentions,
        signatoryName: soc.signatoryName,
        logoSignedUrl,
        iban,
        bic,
        email: soc.email ?? null,
      } : null,
      tenant: {
        name: tenantName,
        address: tenantAddress ?? null,
        email: to,
        siren: tenantSiren(invoice.tenant),
      },
      lotLabel: null,
      lines: invoice.lines.map((l) => ({
        label: l.label,
        lotNumber: null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        totalHT: l.totalHT,
        vatRate: l.vatRate,
        totalTTC: l.totalTTC,
      })),
      payments: printedPayments.map((p) => ({
        paidAt: p.paidAt.toISOString(),
        method: p.method ?? null,
        amount: p.amount,
      })),
      creditNoteForNumber: invoice.creditNoteFor?.invoiceNumber ?? null,
      creditNoteForDate: invoice.creditNoteFor?.issueDate.toISOString() ?? null,
      note: invoice.note ?? null,
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfBuffer = await renderToBuffer(React.createElement(InvoicePdf, { data: pdfData }) as any);

    const period = invoice.periodStart
      ? new Date(invoice.periodStart).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })
      : new Date(invoice.issueDate).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

    const typeLabel = TYPE_LABELS[invoice.invoiceType as string] ?? "votre facture";

    const lotAddress = invoice.lease?.lot?.building?.addressLine1 ?? "";
    const pdfFileName = buildStorageFileName([
      invoice.invoiceNumber,
      lotAddress,
      tenantName,
    ], "pdf", "facture");

    const isQuittance = invoice.invoiceType === "QUITTANCE";
    // BCC = copies internes (gestionnaires) + mandataires du locataire
    // configurés pour recevoir cette catégorie de document.
    const [internalBcc, mandataireBcc] = await Promise.all([
      getAllEmailCopyBcc(context.societyId),
      getMandataireBccEmails(
        invoice.tenantId,
        isQuittance ? "quittance" : "invoice",
        [to]
      ),
    ]);
    const bcc = [
      ...(Array.isArray(internalBcc) ? internalBcc : internalBcc ? [internalBcc] : []),
      ...mandataireBcc,
    ];
    const wasAlreadySent = !!invoice.sentAt;
    const contextForProof = {
      societyId: context.societyId,
      sentById: context.userId,
      entityType: isQuittance ? "RECEIPT" : "INVOICE",
      entityId: invoice.id,
      invoiceId: invoice.id,
      tenantId: invoice.tenantId,
      leaseId: invoice.leaseId ?? null,
      recipientName: tenantName,
      evidence: {
        route: "/api/invoices/[id]/send-email",
        invoiceNumber: invoice.invoiceNumber,
        invoiceType: invoice.invoiceType,
        period,
        wasAlreadySent,
        pdfFileName,
      },
    };

    if (clearance && !await emissionClearance(context.societyId,id,clearance.version)) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    const emailQuota = await emailQuotaResponse(context.societyId);
    if (emailQuota) return emailQuota;
    const { path: uploadedStoragePath, sha256, reservationId } = await archivePdf(supabase,
      env.SUPABASE_STORAGE_BUCKET ?? "documents", invoice, pdfBuffer, pdfFileName, "envoi");
    if (clearance && !await emissionClearance(context.societyId,id,clearance.version)) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    const proofContext = {
      ...contextForProof,
      evidence: { ...contextForProof.evidence, pdfReservationId: reservationId },
    };
    const emailResult = isQuittance
      ? await sendReceiptEmail({
          to,
          tenantName,
          invoiceRef: invoice.invoiceNumber,
          amount: invoice.totalTTC,
          period,
          paidAt: (receiptPaidAt(printedPayments) ?? new Date()).toLocaleDateString("fr-FR"),
          societyName: soc?.name ?? "",
          pdfAttachment: { filename: pdfFileName, content: pdfBuffer, storagePath: uploadedStoragePath },
          bcc,
          proofContext,
        })
      : await sendInvoiceEmail({
          to,
          tenantName,
          invoiceRef: invoice.invoiceNumber,
          amount: invoice.totalTTC,
          dueDate: new Date(invoice.dueDate).toLocaleDateString("fr-FR"),
          period,
          societyName: soc?.name ?? "",
          typeLabel,
          isAvoir: invoice.invoiceType === "AVOIR",
          items: invoice.lines.map((l) => ({ label: l.label, amount: l.totalTTC })),
          pdfAttachment: { filename: pdfFileName, content: pdfBuffer, storagePath: uploadedStoragePath },
          bcc,
          proofContext,
        });

    if (!emailResult.success)
      return NextResponse.json({ error: { code: "EMAIL_ERROR", message: emailResult.error ?? "Erreur d'envoi" } }, { status: 500 });

    const sentAt = new Date();
    await prisma.$transaction(async tx => {
      if (!wasAlreadySent) await tx.invoice.updateMany({
        where: { id, societyId: context.societyId, status: { in: ["VALIDEE", "EN_ATTENTE"] } },
        data: { status: "ENVOYEE" },
      });
      if (!await tx.document.findFirst({ where: { societyId: context.societyId, storagePath: uploadedStoragePath } }))
        await tx.document.create({ data: {
          societyId: context.societyId, tenantId: invoice.tenantId, leaseId: invoice.leaseId,
          fileName: pdfFileName, fileUrl: uploadedStoragePath, storagePath: uploadedStoragePath,
          fileSize: pdfBuffer.length, mimeType: "application/pdf", category: isQuittance ? "quittance" : "facture",
          description: `PDF envoyé le ${sentAt.toLocaleDateString("fr-FR")}`,
        } });
      await tx.auditLog.create({ data: { societyId: context.societyId, action: "SEND_EMAIL", entity: "Invoice", entityId: id,
        details: { storagePath: uploadedStoragePath, sha256, proofId: emailResult.proofId ?? null } } });
    await tx.invoice.update({
      where: { id, societyId: context.societyId },
      data: {
        fileUrl: uploadedStoragePath,
        sentAt: wasAlreadySent ? invoice.sentAt : sentAt,
        ...(snapshotPreviousBalance
          ? { previousBalanceSnapshot: previousBalance, previousBalanceSnapshotAt: sentAt }
          : {}),
        sentBy: wasAlreadySent ? (invoice.sentBy ?? to) : to,
        ...(emailResult.emailId ? { resendEmailId: emailResult.emailId } : {}),
        emailDeliveryStatus: null,

      },
    });

    });
    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "SEND_EMAIL",
      entity: "Invoice",
      entityId: id,
      details: {
        to,
        invoiceNumber: invoice.invoiceNumber,
        emailId: emailResult.emailId ?? null,
        proofId: emailResult.proofId ?? null,
        proofError: emailResult.proofError ?? null,
        event: wasAlreadySent ? "RESEND_INVOICE_EMAIL" : "SEND_INVOICE_EMAIL",
        sentAt: sentAt.toISOString(),
        previousSentAt: invoice.sentAt?.toISOString() ?? null,
      },
    });

    return NextResponse.json({ success: true, emailId: emailResult.emailId, proofId: emailResult.proofId, resent: wasAlreadySent });
  } catch (error) {
    if (error instanceof PdfReservationConflict) return NextResponse.json({
      error:{code:"ORIGINAL_CONFLICT",message:"Dépôt suspendu. Vérifiez le dossier et rapprochez la réservation du stockage avant toute reprise."}
    },{status:409,headers:{"Cache-Control":"private, no-store"}});
    console.error("[send-email]", error);
    return NextResponse.json({ error: { code: "SEND_ERROR", message: "Erreur lors de l'envoi" } }, { status: 500 });
  }
}
