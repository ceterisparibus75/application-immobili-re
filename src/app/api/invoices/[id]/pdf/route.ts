import { readInvoiceOriginal } from "@/lib/invoice-original";
import { getTenantDisplayName } from "@/lib/tenant-format";
import { emissionClearance, HOLD } from "@/lib/invoice-clearance";
import { archivePdf, PdfReservationConflict } from "@/lib/pdf-archive";
import { resolveLogoStoragePath } from "@/lib/logo-path";
import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";
import { NextRequest, NextResponse } from "next/server";
import { loadReceiptPayments } from "@/lib/receipt-payments";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { resolveInvoiceBankDetails } from "@/lib/invoice-bank-details";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdf } from "@/lib/invoice-pdf";
import { tenantSiren } from "@/lib/einvoicing-data";
import { createClient } from "@supabase/supabase-js";
import { resolveInvoicePreviousBalance } from "@/lib/tenant-balances";
import { createAuditLog } from "@/lib/audit";
import * as nodePath from "path";
import { env } from "@/lib/env";
import { buildStorageFileName } from "@/lib/storage-path";
import React from "react";

const STORAGE_BUCKET = "documents";

function getSupabaseClient() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const isPreview = _req.nextUrl.searchParams.get("preview") === "1";
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "read" }, minRole: "COMPTABLE" });
    if (routeContext instanceof NextResponse) {
      if (routeContext.status === 400)
        return NextResponse.json({ error: { code: "NO_SOCIETY", message: "Société non sélectionnée" } }, { status: 400 });
      if (routeContext.status === 403)
        return NextResponse.json({ error: { code: "FORBIDDEN", message: "Accès refusé" } }, { status: 403 });
      return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non authentifié" } }, { status: 401 });
    }
    const context = routeContext;

    const { id } = await params;

    // 4. Récupération de la facture
    const invoice = await prisma.invoice.findFirst({
      where: { id, societyId: context.societyId },
      include: {
        society: true,
        tenant: true,
        lines: true,
        payments: { orderBy: { paidAt: "asc" } },
        creditNoteFor: { select: { invoiceNumber: true, issueDate: true } },
        lease: { include: { lot: { include: { building: true } } } },
      },
    });
    if (!invoice)
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Facture introuvable" } }, { status: 404 });
    if (!invoice.invoiceNumber && !isPreview)
      return NextResponse.json({ error: { code: "DRAFT", message: "Impossible de générer un PDF pour un brouillon non validé" } }, { status: 400 });

    if (unsafeInvoiceText(invoice)) return NextResponse.json({ error: { code: "BANK_TEXT", message: BANK_TEXT_ERROR } }, { status: 409 });
    const soc = invoice.society;

    const unavailable = () => NextResponse.json({error:{code:"ORIGINAL_UNAVAILABLE",
      message:"Original non vérifiable. Consultez l’historique des PDF."}},
      {status:409,headers:{"Cache-Control":"private, no-store"}});
    if (invoice.id !== id || invoice.societyId !== context.societyId ||
        invoice.tenant.id !== invoice.tenantId || invoice.tenant.societyId !== context.societyId ||
        invoice.tenant.deletedAt || (invoice.leaseId && (!invoice.lease || invoice.lease.id !== invoice.leaseId ||
        invoice.lease.societyId !== context.societyId || invoice.lease.tenantId !== invoice.tenantId ||
        invoice.lease.deletedAt))) return unavailable();
    if (invoice.fileUrl || invoice.sentAt || invoice.sentBy || invoice.resendEmailId ||
        (invoice.invoiceNumber && (invoice.invoiceType === "QUITTANCE" ||
          !["VALIDEE","EN_ATTENTE"].includes(invoice.status)))) {
      if (!invoice.invoiceNumber || !invoice.fileUrl || invoice.status === "BROUILLON") return unavailable();
      const bytes = await readInvoiceOriginal(invoice).catch(()=>null);
      if (!bytes) return unavailable();
      const current = await prisma.invoice.findFirst({
        where:{id,societyId:context.societyId,tenantId:invoice.tenantId,leaseId:invoice.leaseId,
          updatedAt:invoice.updatedAt,fileUrl:invoice.fileUrl,tenant:{societyId:context.societyId,deletedAt:null},
          ...(invoice.leaseId && {lease:{societyId:context.societyId,tenantId:invoice.tenantId,deletedAt:null}})},
        select:{id:true},
      });
      const access = await requireActiveSocietyRouteContext({access:{module:"facturation",permission:"read"},minRole:"COMPTABLE"});
      if (access instanceof NextResponse) return access;
      if (!current || access.userId !== context.userId || access.societyId !== context.societyId) return unavailable();
      return new NextResponse(bytes,{headers:{"Content-Type":"application/pdf","Cache-Control":"private, no-store",
        "Content-Disposition":"inline; filename=archive-"+Buffer.from(id).toString("hex")+".pdf"}});
    }
    // Une référence disparue ne doit pas redevenir une première génération.
    if (invoice.invoiceNumber && await prisma.auditLog.findFirst({
      where:{societyId:context.societyId,entity:"Invoice",entityId:id,OR:[
        {action:"SEND_EMAIL"},{action:"GENERATE_PDF",details:{path:["format"],equals:"pdf-version"}},
      ]},select:{id:true},
    })) return unavailable();
    const clearance = !invoice.invoiceNumber ? null : await emissionClearance(context.societyId,id,undefined,invoice);
    if (invoice.invoiceNumber && !clearance) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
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

    // 6. Logo société (base64 pour intégration dans le PDF)
    let logoSignedUrl: string | null = null;
    const supabase = getSupabaseClient();
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? STORAGE_BUCKET;
    if (soc?.logoUrl && resolveLogoStoragePath(soc.logoUrl, context.societyId)) {
      // Sanitize path: decode URL-encoded chars, normalize with posix to collapse all traversals
      let decoded = soc.logoUrl;
      try { decoded = decodeURIComponent(decoded); decoded = decodeURIComponent(decoded); } catch { /* ignore */ }
      const normalized = nodePath.posix.normalize(decoded.replace(/\0/g, "")).replace(/^\/+/, "");
      if (normalized.startsWith("..")) { throw new Error("Path traversal detected"); }
      const cleanPath = normalized;
      try {
        // Résoudre le chemin de stockage : chemin relatif ou URL Supabase complète
        let storagePath = cleanPath;
        if (cleanPath.startsWith("http")) {
          // Extraire le chemin depuis une URL Supabase (upload/sign, sign, ou public)
          const m = cleanPath.match(/\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/);
          storagePath = m ? m[1] : "";
        }
        if (storagePath && supabase) {
          const { data: blob, error: dlError } = await supabase.storage.from(bucket).download(storagePath);
          if (dlError) {
            console.error("[pdf] Erreur téléchargement logo:", dlError.message, "| path:", storagePath, "| bucket:", bucket);
          } else if (blob) {
            const ab = await blob.arrayBuffer();
            const b64 = Buffer.from(ab).toString("base64");
            const mime = /\.png$/i.test(storagePath) ? "image/png" : "image/jpeg";
            logoSignedUrl = `data:${mime};base64,${b64}`;
          }
        }
      } catch (logoErr) {
        console.error("[pdf] Exception logo:", logoErr);
      }
    }

    // 7. Solde précédent = solde du compte locataire AVANT cette facture.
    // Utilise la même logique que /locataires/[id] pour rester cohérent
    // (inclut avoirs, ajustements non réconciliés, surplus bancaires non
    // affectés — donc un locataire ayant trop versé apparaîtra en négatif).
    // Une facture déjà envoyée reprend le solde figé à son premier envoi.
    const previousBalance = await resolveInvoicePreviousBalance(context.societyId, invoice);

    // Quittance : règlements lus sur l'appel de loyer constaté, jamais sur un paiement
    // propre (décision du 15/12/2026, src/lib/receipt-payments.ts).
    const printedPayments = invoice.invoiceType === "QUITTANCE"
      ? await loadReceiptPayments(invoice)
      : invoice.payments;

    // 8. Construction des données pour le PDF
    const lot = invoice.lease?.lot;
    const lotLabel = lot
      ? `${lot.number} - ${lot.building.addressLine1 ?? ""}, ${lot.building.postalCode ?? ""} ${lot.building.city ?? ""}`
      : null;

    const tenantName = getTenantDisplayName({...invoice.tenant,displayName:null},"---");
    const tenantAddress =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? invoice.tenant.companyAddress
        : invoice.tenant.personalAddress;

    const pdfData = {
      invoiceNumber: invoice.invoiceNumber ?? "Prévisualisation",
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
      society: soc
        ? {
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
          }
        : null,
      tenant: {
        name: tenantName,
        address: tenantAddress ?? null,
        email: invoice.tenant.email ?? null,
        siren: tenantSiren(invoice.tenant),
      },
      lotLabel,
      lines: invoice.lines.map((l) => ({
        label: l.label,
        lotNumber: lot?.number ?? null,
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

    // La consultation conserve la date de la pièce examinée, y compris à date future.
    // 9. Génération du PDF
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = () => renderToBuffer(React.createElement(InvoicePdf, { data: pdfData }) as any);

    // 10. Upload dans Supabase Storage (si configuré)
    // Nom déterministe pour la compta :
    // - numéro de pièce en premier (retrouver l'écriture depuis le classeur)
    // - période au format MM-YYYY basée sur periodStart (mois FACTURÉ,
    //   ex. facture émise le 25/09 pour le loyer d'octobre -> 10-2026).
    //   Fallback issueDate pour les documents sans période (avoirs, hors
    //   loyer, factures libres).
    const buildingName = lot?.building?.name ?? lot?.building?.addressLine1 ?? "";
    const periodDate = invoice.periodStart
      ? new Date(invoice.periodStart)
      : new Date(invoice.issueDate);
    const period = `${String(periodDate.getMonth() + 1).padStart(2, "0")}-${periodDate.getFullYear()}`;
    const pdfFileName = buildStorageFileName(
      [invoice.invoiceNumber ?? "previsualisation", buildingName, tenantName, period],
      "pdf",
      "facture"
    );
    if (clearance && !await emissionClearance(context.societyId,id,clearance.version)) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    const pdfBuffer = isPreview ? await render() :
      (await archivePdf(supabase, bucket, invoice, async () => {
        const bytes=await render();
        // Le rédacteur PDF garde le verrou. Seul le compte applicatif peut relire le dossier.
        if (!clearance || !await emissionClearance(context.societyId, id, clearance.version)) {
          throw new PdfReservationConflict();
        }
        return bytes;
      }, pdfFileName, "generation")).bytes;
    if (isPreview && clearance && !await emissionClearance(context.societyId,id,clearance.version)) {
      return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    }
    const finalAccess = await requireActiveSocietyRouteContext({access:{module:"facturation",permission:"read"},minRole:"COMPTABLE"});
    if (finalAccess instanceof NextResponse) return finalAccess;
    if (finalAccess.userId!==context.userId || finalAccess.societyId!==context.societyId) return unavailable();

    // 11. Audit log
    if (!isPreview) {
      await createAuditLog({
        societyId: context.societyId,
        userId: context.userId,
        action: "GENERATE_PDF",
        entity: "Invoice",
        entityId: id,
        details: { invoiceNumber: invoice.invoiceNumber },
      });
    }

    // 12. Réponse
    const filename = pdfFileName;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Content-Length": String(pdfBuffer.length),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    if (error instanceof PdfReservationConflict) return NextResponse.json({
      error:{code:"ORIGINAL_CONFLICT",message:"Dépôt suspendu. Vérifiez le dossier et rapprochez la réservation du stockage avant toute reprise."}
    },{status:409,headers:{"Cache-Control":"private, no-store"}});
    console.error("[pdf]", error);
    return NextResponse.json(
      { error: { code: "PDF_ERROR", message: "Erreur lors de la génération du PDF" } },
      { status: 500 }
    );
  }
}
