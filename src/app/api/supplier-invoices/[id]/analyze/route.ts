import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { analyzeSupplierInvoice, type SupplierInvoiceAIResult } from "@/lib/supplier-invoice-ai";
import { encrypt } from "@/lib/encryption";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { aiQuotaResponse } from "@/lib/ai-quota";
import {
  isSupplierInvoiceFinanciallyEditable,
  SUPPLIER_INVOICE_ANALYSIS_DISCARDED_MESSAGE,
  SUPPLIER_INVOICE_EDITABLE_STATUSES,
} from "@/lib/supplier-invoice-editing";
import { escapeLikeWildcards } from "@/lib/prisma-like";

export const dynamic = "force-dynamic";

function countExtractedFields(result: SupplierInvoiceAIResult): number {
  const fields: Array<keyof Omit<SupplierInvoiceAIResult, "currency" | "confidence">> = [
    "supplierName",
    "supplierSiret",
    "supplierAddress",
    "supplierIban",
    "supplierBic",
    "invoiceNumber",
    "invoiceDate",
    "dueDate",
    "amountHT",
    "amountVAT",
    "amountTTC",
    "vatRate",
    "description",
    "periodStart",
    "periodEnd",
  ];

  return fields.filter((field) => result[field] !== null && result[field] !== undefined).length;
}

type SupplierAssignment = {
  buildingId?: string;
  categoryId?: string;
  accountingAccountId?: string;
};

function normalizeSupplierName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

async function resolveHistoricSupplierAssignment(
  societyId: string,
  invoiceId: string,
  supplierName: string | null
): Promise<SupplierAssignment> {
  if (!supplierName) return {};

  const previousInvoices = await prisma.supplierInvoice.findMany({
    where: {
      societyId,
      id: { not: invoiceId },
      supplierName: { equals: escapeLikeWildcards(normalizeSupplierName(supplierName)), mode: "insensitive" },
      OR: [
        { buildingId: { not: null } },
        { categoryId: { not: null } },
        { accountingAccountId: { not: null } },
      ],
    },
    select: {
      buildingId: true,
      categoryId: true,
      accountingAccountId: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 20,
  });

  const signatures = new Map<string, SupplierAssignment>();
  for (const previous of previousInvoices) {
    const assignment = {
      buildingId: previous.buildingId ?? undefined,
      categoryId: previous.categoryId ?? undefined,
      accountingAccountId: previous.accountingAccountId ?? undefined,
    };
    const signature = [
      assignment.buildingId ?? "",
      assignment.categoryId ?? "",
      assignment.accountingAccountId ?? "",
    ].join("|");
    signatures.set(signature, assignment);
  }

  return signatures.size === 1 ? [...signatures.values()][0] : {};
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id } = await params;

  // ── Authentification : Bearer CRON_SECRET OU session NextAuth ────────────
  const authHeader = request.headers.get("Authorization");
  const isCronCall = verifyCronSecret(authHeader);

  let sessionSocietyId: string | undefined;

  if (!isCronCall) {
    const context = await requireActiveSocietyRouteContext({ minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) {
      return context;
    }
    sessionSocietyId = context.societyId;
  }
  // Garde-fou : jamais de recherche sans filtre de société hors appel planifié
  // (Prisma ignore un `societyId: undefined`).
  if (!isCronCall && !sessionSocietyId) {
    return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  }

  // ── Récupérer la facture ───────────────────────────────────────────────────
  // Appel depuis une session : recherche limitée à la société active, réponse 404
  // identique pour une facture inconnue ou d'une autre société (aucun oracle
  // d'existence — revue de sécurité du 20/12/2026).
  const invoice = await prisma.supplierInvoice.findFirst({
    where: isCronCall ? { id } : { id, societyId: sessionSocietyId },
    select: {
      id: true,
      societyId: true,
      status: true,
      storagePath: true,
      mimeType: true,
      supplierName: true,
      amountTTC: true,
    },
  });

  if (!invoice) {
    return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
  }

  // Une facture validée (ou payée) a déjà produit ses écritures : une nouvelle
  // analyse écraserait les montants et le fournisseur contrôlés.
  if (!isSupplierInvoiceFinanciallyEditable(invoice.status)) {
    return NextResponse.json(
      { error: "Une facture validée ne peut pas être réanalysée" },
      { status: 409 }
    );
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json(
      { error: "Stockage non configuré" },
      { status: 503 }
    );
  }

  const aiQuota = await aiQuotaResponse(invoice.societyId);
  if (aiQuota) return aiQuota;
  // ── Marquer comme en cours d'analyse ─────────────────────────────────────
  await prisma.supplierInvoice.update({
    where: { id },
    data: { aiStatus: "pending" },
  });

  try {
    // ── Télécharger le PDF depuis Supabase Storage ────────────────────────
    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

    const { data: fileData, error: downloadError } = await supabase.storage
      .from(bucket)
      .download(invoice.storagePath);

    if (downloadError || !fileData) {
      console.error("[analyze] Téléchargement PDF échoué", downloadError);
      await prisma.supplierInvoice.update({
        where: { id },
        data: { aiStatus: "error" },
      });
      return NextResponse.json(
        { error: "Impossible de télécharger le PDF" },
        { status: 500 }
      );
    }

    const arrayBuffer = await fileData.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // ── Analyse IA ────────────────────────────────────────────────────────
    const result = await analyzeSupplierInvoice(buffer, invoice.mimeType ?? "application/pdf");
    const extractedFieldsCount = countExtractedFields(result);

    if (extractedFieldsCount === 0) {
      await prisma.supplierInvoice.update({
        where: { id },
        data: {
          aiConfidence: 0,
          aiAnalyzedAt: new Date(),
          aiStatus: "error",
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          aiRawMetadata: result as any,
        },
      });

      return NextResponse.json(
        { error: "Analyse IA sans données exploitables" },
        { status: 422 }
      );
    }

    // ── Chiffrer l'IBAN si présent ────────────────────────────────────────
    let supplierIbanEncrypted: string | null = null;
    if (result.supplierIban) {
      supplierIbanEncrypted = encrypt(result.supplierIban);
    }
    const historicAssignment = await resolveHistoricSupplierAssignment(
      invoice.societyId,
      id,
      result.supplierName
    );

    // ── Persister les données extraites ───────────────────────────────────
    // Mise à jour conditionnelle (A65) : si la facture a été validée pendant
    // l'analyse, sa charge et son écriture portent les montants validés ; les
    // résultats de l'IA ne doivent pas les écraser.
    const persisted = await prisma.supplierInvoice.updateMany({
      where: { id, status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] } },
      data: {
        supplierName: result.supplierName ?? undefined,
        supplierSiret: result.supplierSiret ?? undefined,
        supplierAddress: result.supplierAddress ?? undefined,
        supplierIbanEncrypted: supplierIbanEncrypted ?? undefined,
        supplierBic: result.supplierBic ?? undefined,
        invoiceNumber: result.invoiceNumber ?? undefined,
        invoiceDate: result.invoiceDate ? new Date(result.invoiceDate) : undefined,
        dueDate: result.dueDate ? new Date(result.dueDate) : undefined,
        amountHT: result.amountHT ?? undefined,
        amountVAT: result.amountVAT ?? undefined,
        amountTTC: result.amountTTC ?? undefined,
        vatRate: result.vatRate ?? undefined,
        currency: result.currency,
        description: result.description ?? undefined,
        periodStart: result.periodStart ? new Date(result.periodStart) : undefined,
        periodEnd: result.periodEnd ? new Date(result.periodEnd) : undefined,
        buildingId: historicAssignment.buildingId,
        categoryId: historicAssignment.categoryId,
        accountingAccountId: historicAssignment.accountingAccountId,
        aiConfidence: result.confidence,
        aiAnalyzedAt: new Date(),
        aiStatus: "done",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        aiRawMetadata: result as any,
      },
    });
    if (persisted.count !== 1) {
      // Seul l'état de l'analyse est mis à jour, jamais les montants.
      await prisma.supplierInvoice
        .update({ where: { id }, data: { aiStatus: "skipped" } })
        .catch(() => undefined);
      return NextResponse.json({ error: SUPPLIER_INVOICE_ANALYSIS_DISCARDED_MESSAGE }, { status: 409 });
    }

    return NextResponse.json({
      ok: true,
      data: {
        invoiceId: id,
        aiStatus: "done",
        supplierName: result.supplierName,
        amountTTC: result.amountTTC,
        extractedFieldsCount,
      },
    });
  } catch (err) {
    console.error("[analyze] Erreur analyse IA", err);
    await prisma.supplierInvoice.update({
      where: { id },
      data: { aiStatus: "error" },
    }).catch(() => undefined);

    return NextResponse.json(
      { error: "Erreur lors de l'analyse IA" },
      { status: 500 }
    );
  }
}
