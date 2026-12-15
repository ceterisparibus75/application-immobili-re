import { NextRequest, NextResponse } from "next/server";
import { loadReceiptPayments, receiptPaidAt } from "@/lib/receipt-payments";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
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
    const routeContext = await requireActiveSocietyRouteContext({ minRole: "COMPTABLE" });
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
        lease: { select: { id: true, leaseType: true, lot: { select: { id: true, number: true, building: { select: { name: true, addressLine1: true } } } } } },
      },
    });
    if (!invoice)
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Facture introuvable" } }, { status: 404 });

    if (invoice.status === "BROUILLON" || !invoice.invoiceNumber)
      return NextResponse.json({ error: { code: "INVALID_STATUS", message: "Impossible d'envoyer une facture en brouillon. Veuillez d'abord la valider." } }, { status: 400 });

    const to = invoice.tenant.billingEmail || invoice.tenant.email;
    if (!to)
      return NextResponse.json({ error: { code: "NO_EMAIL", message: "Le locataire n'a pas d'adresse email" } }, { status: 400 });

    const soc = invoice.society;

    // Coordonnées bancaires (substitution usufruitier si démembrement)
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
    if (soc?.logoUrl) {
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

    let previousBalance = 0;
    if (invoice.lease?.id) {
      const [unpaid, adjustments] = await Promise.all([
        prisma.invoice.findMany({
          where: {
            societyId: context.societyId,
            leaseId: invoice.lease.id,
            id: { not: invoice.id },
            // Une quittance n'est pas une dette : elle n'a plus de paiement propre (15/12/2026).
            invoiceType: { not: "QUITTANCE" },
            status: { in: ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE", "LITIGIEUX"] },
          },
          select: { totalTTC: true, payments: { select: { amount: true } } },
        }),
        prisma.tenantBalanceAdjustment.findMany({
          where: {
            societyId: context.societyId,
            tenantId: invoice.tenantId,
            dueDate: { lte: invoice.issueDate },
            OR: [{ leaseId: invoice.lease.id }, { leaseId: null }],
          },
          select: { amount: true },
        }),
      ]);
      previousBalance = unpaid.reduce((sum, inv) => {
        const paid = inv.payments.reduce((a, pp) => a + pp.amount, 0);
        return sum + (inv.totalTTC - paid);
      }, adjustments.reduce((sum, adjustment) => sum + adjustment.amount, 0));
    }

    // Quittance : règlements lus sur l'appel de loyer constaté, jamais sur un paiement
    // propre (décision du 15/12/2026, src/lib/receipt-payments.ts).
    const printedPayments = invoice.invoiceType === "QUITTANCE"
      ? await loadReceiptPayments(invoice)
      : invoice.payments;

    const pdfData = {
      invoiceNumber: invoice.invoiceNumber,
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
    const proofContext = {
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

    const emailQuota = await emailQuotaResponse(context.societyId);
    if (emailQuota) return emailQuota;
    const emailResult = isQuittance
      ? await sendReceiptEmail({
          to,
          tenantName,
          invoiceRef: invoice.invoiceNumber,
          amount: invoice.totalTTC,
          period,
          paidAt: (receiptPaidAt(printedPayments) ?? new Date()).toLocaleDateString("fr-FR"),
          societyName: soc?.name ?? "",
          pdfAttachment: { filename: pdfFileName, content: pdfBuffer },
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
          pdfAttachment: { filename: pdfFileName, content: pdfBuffer },
          bcc,
          proofContext,
        });

    if (!emailResult.success)
      return NextResponse.json({ error: { code: "EMAIL_ERROR", message: emailResult.error ?? "Erreur d'envoi" } }, { status: 500 });

    const sentAt = new Date();
    let uploadedStoragePath: string | null = null;

    // Dépôt automatique du PDF dans le module documents
    if (supabase) {
      try {
        const bucketName = env.SUPABASE_STORAGE_BUCKET ?? "documents";
        const year = new Date(invoice.issueDate).getFullYear();
        const folder = isQuittance ? "quittances" : "invoices";
        const docStoragePath = `${folder}/${context.societyId}/${year}/${pdfFileName}`;

        const { error: uploadError } = await supabase.storage
          .from(bucketName)
          .upload(docStoragePath, pdfBuffer, { contentType: "application/pdf", upsert: true });
        if (uploadError) {
          console.error("[send-email] Upload document échoué:", uploadError.message, "path:", docStoragePath);
          throw uploadError;
        }
        uploadedStoragePath = docStoragePath;

        await prisma.document.create({
          data: {
            societyId: context.societyId,
            tenantId: invoice.tenantId,
            ...(invoice.leaseId ? { leaseId: invoice.leaseId } : {}),
            fileName: pdfFileName,
            fileUrl: docStoragePath,
            storagePath: docStoragePath,
            fileSize: pdfBuffer.length,
            mimeType: "application/pdf",
            category: isQuittance ? "quittance" : "facture",
            description: isQuittance
              ? `Quittance ${invoice.invoiceNumber} ${wasAlreadySent ? "renvoyée" : "envoyée"} par email le ${sentAt.toLocaleDateString("fr-FR")}`
              : `Facture ${invoice.invoiceNumber} ${wasAlreadySent ? "renvoyée" : "envoyée"} par email le ${sentAt.toLocaleDateString("fr-FR")}`,
          },
        });
      } catch (docError) {
        console.error("[send-email] Dépôt document échoué (non bloquant):", docError);
      }
    }

    if (emailResult.proofId && uploadedStoragePath) {
      await prisma.emailDeliveryProof.updateMany({
        where: { id: emailResult.proofId, societyId: context.societyId },
        data: { attachmentStoragePath: uploadedStoragePath },
      });
    }

    const nextStatus =
      !wasAlreadySent && (invoice.status === "VALIDEE" || invoice.status === "EN_ATTENTE")
        ? "ENVOYEE"
        : invoice.status;

    await prisma.invoice.update({
      where: { id },
      data: {
        ...(uploadedStoragePath ? { fileUrl: uploadedStoragePath } : {}),
        sentAt: wasAlreadySent ? invoice.sentAt : sentAt,
        sentBy: wasAlreadySent ? (invoice.sentBy ?? to) : to,
        ...(emailResult.emailId ? { resendEmailId: emailResult.emailId } : {}),
        emailDeliveryStatus: null,
        status: nextStatus,
      },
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
    console.error("[send-email]", error);
    return NextResponse.json({ error: { code: "SEND_ERROR", message: "Erreur lors de l'envoi" } }, { status: 500 });
  }
}
