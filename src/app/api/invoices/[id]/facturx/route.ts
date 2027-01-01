import { rentalLocation } from "@/lib/rental-location";
import { emissionClearance, HOLD } from "@/lib/invoice-clearance";
import { resolveLogoStoragePath } from "@/lib/logo-path";
/**
 * GET /api/invoices/[id]/facturx
 *
 * Génère un fichier Factur-X avec XML CII EN 16931 embarqué.
 * Structure EN 16931 avec les données exigées par la réforme (SIREN, catégorie
 * d'opération, motif d'exonération, facture d'origine des avoirs) — voir
 * src/lib/einvoice-generator.ts. Refusé pour une quittance (ce n'est pas une facture).
 *
 * Le PDF standard est d'abord généré via @react-pdf/renderer, puis le XML
 * CII est embarqué dedans via node-zugferd pour produire un fichier hybride
 * lisible par l'humain et traitable automatiquement par les logiciels comptables.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { resolveInvoiceBankDetails } from "@/lib/invoice-bank-details";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdf } from "@/lib/invoice-pdf";
import { generateFacturX, InvoiceDataError } from "@/lib/einvoice-generator";
import { buildEInvoiceExtras, tenantSiren } from "@/lib/einvoicing-data";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import * as nodePath from "path";
import { env } from "@/lib/env";
import React from "react";

const STORAGE_BUCKET = "documents";

function getSupabaseClient() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "read" }, minRole: "COMPTABLE" });
    if (routeContext instanceof NextResponse) {
      if (routeContext.status === 400)
        return NextResponse.json(
          { error: { code: "NO_SOCIETY", message: "Société non sélectionnée" } },
          { status: 400 }
        );
      if (routeContext.status === 403)
        return NextResponse.json(
          { error: { code: "FORBIDDEN", message: "Accès refusé" } },
          { status: 403 }
        );
      return NextResponse.json(
        { error: { code: "UNAUTHORIZED", message: "Non authentifié" } },
        { status: 401 }
      );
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
        creditNoteFor: { select: { invoiceNumber: true, issueDate: true, tenantId:true, societyId:true, leaseId:true, buildingId:true, invoiceType:true } },
        lease: { include: { lot: { include: { building: true } }, leaseLots: { select: { lot: { select: { buildingId: true } } } } } },
      },
    });
    if (!invoice)
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Facture introuvable" } }, { status: 404 });
    if (!invoice.invoiceNumber)
      return NextResponse.json({ error: { code: "DRAFT", message: "Impossible de générer un Factur-X pour un brouillon non validé" } }, { status: 400 });
    // Une quittance n'est pas une facture : un Factur-X (type 380) la ferait passer
    // pour une seconde facture de la même opération.
    if (invoice.invoiceType === "QUITTANCE")
      return NextResponse.json({ error: { code: "NOT_AN_INVOICE", message: "Une quittance n'est pas une facture : aucun Factur-X n'est généré" } }, { status: 400 });

    if (invoice.invoiceType === "DEPOT_DE_GARANTIE")
      return NextResponse.json({ error: { code: "NOT_AN_INVOICE", message: "Un dépôt de garantie ne donne pas lieu à un Factur-X." } }, { status: 400 });
    const eInvoiceExtras = buildEInvoiceExtras(invoice);
    if (!eInvoiceExtras.buyer?.siren && !eInvoiceExtras.buyer?.privateIndividual)
      return NextResponse.json({ error: { code: "MISSING_BUYER_ID", message: "Identifiant de l’acheteur manquant." } }, { status: 400 });
    const soc = invoice.society;

    // 5. Coordonnées bancaires (substitution usufruitier si démembrement)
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

    // 6. Logo société (base64)
    let logoSignedUrl: string | null = null;
    const supabase = getSupabaseClient();
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? STORAGE_BUCKET;
    if (soc?.logoUrl && resolveLogoStoragePath(soc.logoUrl, context.societyId)) {
      let decoded = soc.logoUrl;
      try {
        decoded = decodeURIComponent(decoded);
        decoded = decodeURIComponent(decoded);
      } catch { /* ignore */ }
      const normalized = nodePath.posix
        .normalize(decoded.replace(/\0/g, ""))
        .replace(/^\/+/, "");
      if (normalized.startsWith("..")) {
        throw new Error("Path traversal detected");
      }
      const cleanPath = normalized;
      try {
        let storagePath = cleanPath;
        if (cleanPath.startsWith("http")) {
          const m = cleanPath.match(
            /\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/
          );
          storagePath = m ? m[1] : "";
        }
        if (storagePath && supabase) {
          const { data: blob, error: dlError } = await supabase.storage
            .from(bucket)
            .download(storagePath);
          if (!dlError && blob) {
            const ab = await blob.arrayBuffer();
            const b64 = Buffer.from(ab).toString("base64");
            const mime = /\.png$/i.test(storagePath) ? "image/png" : "image/jpeg";
            logoSignedUrl = `data:${mime};base64,${b64}`;
          }
        }
      } catch (logoErr) {
        console.error("[facturx] Exception logo:", logoErr);
      }
    }

    // La situation du compte locataire ne fait pas partie du net de cette pièce.
    const lot = invoice.lease?.lot;
    const lotLabel = lot
      ? `${lot.number} - ${lot.building.addressLine1 ?? ""}, ${lot.building.postalCode ?? ""} ${lot.building.city ?? ""}`
      : null;

    const tenantName =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? (invoice.tenant.companyName ?? "---")
        : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "---";

    const tenantAddress =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? invoice.tenant.companyAddress
        : invoice.tenant.personalAddress;


    const pdfData = {
      verifiedServiceLocation: rentalLocation(invoice),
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
      previousBalance: 0,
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
      payments: invoice.payments.map((p) => ({
        paidAt: p.paidAt.toISOString(),
        method: p.method ?? null,
        amount: p.amount,
      })),
      creditNoteForNumber: invoice.creditNoteFor?.invoiceNumber ?? null,
      creditNoteForDate: invoice.creditNoteFor?.issueDate.toISOString() ?? null,
      // Même donnée que le XML (BT-8) : la mention n'est imprimée que si l'option existe.
      vatOnDebits: eInvoiceExtras.vatOnDebits ?? null,
    };

    // 9. Génération du PDF standard
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pdfBuffer = await renderToBuffer(React.createElement(InvoicePdf, { data: { ...pdfData, ...eInvoiceExtras }, facturX: true }) as any);

    // 10. Embedding XML Factur-X dans le PDF → PDF/A-3b
    const facturXBuffer = await generateFacturX(pdfBuffer, {
      ...pdfData,
      note: invoice.note ?? null,
      ...eInvoiceExtras,
    });

    // Le nom lisible reste réservé au téléchargement. La clé de stockage est
    // unique, ASCII et indépendante des noms, adresses et numéros de facture.
    if (!facturXBuffer.subarray(0, 5).equals(Buffer.from("%PDF-")) || !facturXBuffer.includes("factur-x.xml")) {
      throw new Error("Document Factur-X incomplet");
    }
    const year = invoice.issueDate.getUTCFullYear();
    if (clearance && !await emissionClearance(context.societyId,id,clearance.version)) return NextResponse.json({error:{code:"REVIEW_REQUIRED",message:HOLD}}, {status:409});
    const path = `invoices/${context.societyId}/${year}/${randomUUID()}_facturx.pdf`;
    const sha256 = createHash("sha256").update(facturXBuffer).digest("hex");
    try {
      if (!supabase) throw new Error();
      const storage = supabase.storage.from(bucket);
      const upload = await storage.upload(path, facturXBuffer, {
        contentType: "application/pdf",
        upsert: false,
      });
      if (upload.error || upload.data?.path !== path) throw new Error();
      const copy = await storage.download(path);
      if (copy.error || !copy.data || copy.data.size !== facturXBuffer.length ||
          !facturXBuffer.equals(Buffer.from(await copy.data.arrayBuffer()))) throw new Error();
    } catch {
      console.error("[facturx] Échec du dépôt ou de la vérification");
      return NextResponse.json(
        { error: { code: "FACTURX_STORAGE", message: "Enregistrement du PDF Factur-X non confirmé. Réessayez." } },
        { status: 503 },
      );
    }

    // Le même champ sert aussi aux flux PA et Chorus Pro. Un téléchargement
    // ne doit ni écraser un flux ni annuler une transmission concurrente.
    await prisma.$transaction(async (tx) => {
      if (!invoice.einvoiceXmlUrl || invoice.einvoiceXmlUrl.startsWith("invoices/")) {
        const updated = await tx.invoice.updateMany({
          where: { id, societyId: context.societyId, updatedAt: invoice.updatedAt, einvoiceXmlUrl: invoice.einvoiceXmlUrl },
          data: { einvoiceXmlUrl: path, einvoiceGeneratedAt: new Date() },
        });
        if (updated.count !== 1) throw new Error("Facture modifiée");
      }
      await tx.auditLog.create({
        data: {
          societyId: context.societyId, userId: context.userId, action: "GENERATE_PDF",
          entity: "Invoice", entityId: id,
          details: { invoiceNumber: invoice.invoiceNumber, format: "facturx-en16931", sha256, storagePath: path },
        },
      });
    });

    const downloadFilename = invoice.invoiceNumber.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) + "_facturx.pdf";
    return new NextResponse(new Uint8Array(facturXBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${downloadFilename}"`,
        "Content-Length": String(facturXBuffer.length),
        "Cache-Control": "private, max-age=0, no-store",
      },
    });
  } catch (error) {
    if (error instanceof InvoiceDataError) {
      return NextResponse.json({error:{code:"INVOICE_DATA",message:error.message}}, {status:422});
    }
    console.error("[facturx] Échec de génération ou de validation en base");
    return NextResponse.json(
      {
        error: {
          code: "FACTURX_ERROR",
          message: "Erreur lors de la génération Factur-X",
        },
      },
      { status: 500 }
    );
  }
}
