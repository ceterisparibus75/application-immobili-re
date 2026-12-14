// Génération et envoi des quittances — module serveur interne.
// Volontairement hors "use server" : ces fonctions n'ont pas de contrôle
// d'accès propre et ne doivent pas être exposées comme Server Actions.
// Les appelants (recordPayment, rapprochement bancaire, rattrapages) vérifient
// la société et le rôle avant de les appeler.

import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { decrypt } from "@/lib/encryption";
import { buildStorageFileName } from "@/lib/storage-path";
import { logNonBlocking } from "@/lib/non-blocking-log";
import { createCustomerInvoiceJournalEntry } from "@/lib/accounting-automation";
import { env } from "@/lib/env";
import { getNextReceiptNumber } from "@/actions/invoice-shared";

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
  paymentDate: Date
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

    const existingQuittance = await prisma.invoice.findFirst({
      where: {
        societyId,
        tenantId: paidInvoice.tenantId,
        invoiceType: "QUITTANCE",
        periodStart: paidInvoice.periodStart,
        periodEnd: paidInvoice.periodEnd,
      },
    });
    if (existingQuittance) return { success: true, data: { quittanceId: existingQuittance.id } };

    const quittance = await prisma.$transaction(async (tx) => {
      const invoiceNumber = await getNextReceiptNumber(societyId, tx);
      return tx.invoice.create({
        data: {
          societyId,
          tenantId: paidInvoice.tenantId,
          leaseId: paidInvoice.leaseId,
          invoiceNumber,
          invoiceType: "QUITTANCE",
          status: "VALIDEE",
          issueDate: new Date(),
          dueDate: paymentDate,
          periodStart: paidInvoice.periodStart,
          periodEnd: paidInvoice.periodEnd,
          totalHT: paidInvoice.totalHT,
          totalVAT: paidInvoice.totalVAT,
          totalTTC: paidInvoice.totalTTC,
          lines: {
            create: paidInvoice.lines.map((l) => ({
              label: l.label,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              vatRate: l.vatRate,
              totalHT: l.totalHT,
              totalVAT: l.totalVAT,
              totalTTC: l.totalTTC,
            })),
          },
        },
      });
    });

    await prisma.payment.create({
      data: {
        invoiceId: quittance.id,
        amount: paidInvoice.totalTTC,
        paidAt: paymentDate,
        method: "virement",
        isReconciled: true,
      },
    });
    await prisma.invoice.update({
      where: { id: quittance.id },
      data: { status: "PAYE" },
    });

    // Ecriture comptable de vente associee a la quittance (411 debit / 70x + 4457 credit).
    // Non bloquant : la quittance reste valide en DB meme si la comptabilite
    // automatique echoue (le gestionnaire pourra creer manuellement l'OD si besoin).
    await createCustomerInvoiceJournalEntry(prisma, societyId, quittance.id).catch(
      (err) => {
        console.error(
          "[generateAndSendQuittance] Ecriture comptable echouee pour la quittance",
          quittance.id,
          err
        );
      }
    );

    // Attendu (et non plus lancé sans await) : sur Vercel, une promesse
    // orpheline est gelée dès la fin de la requête et l'email ne part jamais.
    // Les appelants planifient cette fonction via runAfterResponse().
    await generateQuittancePdfAndSend(societyId, quittance.id).catch((err) => {
      console.error("[generateAndSendQuittance] Envoi email/PDF échoué:", err);
    });

    revalidatePath("/facturation");
    revalidatePath("/locataires");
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
  quittanceId: string
) {
  const { renderToBuffer } = await import("@react-pdf/renderer");
  const { InvoicePdf } = await import("@/lib/invoice-pdf");
  const { sendReceiptEmail } = await import("@/lib/email");
  const { getAllEmailCopyBcc } = await import("@/lib/email-copy");
  const { createClient } = await import("@supabase/supabase-js");
  const React = (await import("react")).default;

  const quittance = await prisma.invoice.findFirst({
    where: { id: quittanceId },
    include: {
      lines: true,
      payments: { orderBy: { paidAt: "asc" } },
      society: true,
      tenant: true,
      lease: { select: { lot: { select: { number: true, building: { select: { name: true, addressLine1: true } } } } } },
    },
  });
  if (!quittance) return;

  const soc = quittance.society;
  const tenant = quittance.tenant;
  const to = tenant.billingEmail || tenant.email;
  if (!to) return;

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

  if (soc?.logoUrl && supabase) {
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
    tenant: { name: tenantName, address: tenantAddress ?? null, email: to },
    lotLabel: quittance.lease?.lot
      ? `${quittance.lease.lot.building.name} - Lot ${quittance.lease.lot.number}`
      : null,
    lines: quittance.lines.map((l) => ({
      label: l.label, lotNumber: null, totalHT: l.totalHT, vatRate: l.vatRate, totalTTC: l.totalTTC,
    })),
    payments: quittance.payments.map((p) => ({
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
  await sendReceiptEmail({
    to,
    tenantName,
    invoiceRef: quittance.invoiceNumber!,
    amount: quittance.totalTTC,
    period,
    paidAt: quittance.payments[0]
      ? new Date(quittance.payments[0].paidAt).toLocaleDateString("fr-FR")
      : new Date().toLocaleDateString("fr-FR"),
    societyName: soc?.name ?? "",
    pdfAttachment: { filename: pdfFileName, content: pdfBuffer },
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

  if (supabase) {
    const year = new Date(quittance.issueDate).getFullYear();
    const docStoragePath = `quittances/${societyId}/${year}/${pdfFileName}`;

    const { error: uploadError } = await supabase.storage.from(bucket).upload(docStoragePath, pdfBuffer, {
      contentType: "application/pdf",
      upsert: true,
    });
    if (uploadError) {
      console.error("[generateQuittancePdfAndSend] Upload quittance échoué:", uploadError.message);
      return;
    }

    await prisma.invoice.update({
      where: { id: quittanceId },
      data: { fileUrl: docStoragePath, sentAt: new Date(), sentBy: to, status: "PAYE" },
    });

    await prisma.document.create({
      data: {
        societyId,
        tenantId: quittance.tenantId,
        ...(quittance.leaseId ? { leaseId: quittance.leaseId } : {}),
        fileName: pdfFileName,
        fileUrl: docStoragePath,
        storagePath: docStoragePath,
        fileSize: pdfBuffer.length,
        mimeType: "application/pdf",
        category: "quittance",
        description: `Quittance ${quittance.invoiceNumber} générée automatiquement le ${new Date().toLocaleDateString("fr-FR")}`,
      },
    });
  }

  await createAuditLog({
    societyId,
    userId: "system",
    action: "SEND_EMAIL",
    entity: "Invoice",
    entityId: quittanceId,
    details: { to, invoiceNumber: quittance.invoiceNumber, type: "AUTO_QUITTANCE" },
  });
}
