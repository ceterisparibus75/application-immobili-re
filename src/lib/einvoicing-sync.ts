// Réception des factures électroniques (plateforme agréée) — module serveur
// interne, volontairement hors "use server" : pas de contrôle d'accès ici,
// la fonction ne doit pas être exposée comme Server Action.

import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { getPAClient } from "@/lib/pa-client";
import { env } from "@/lib/env";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

const STORAGE_BUCKET = "documents";

function getSupabase() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

/**
 * Synchronise les factures reçues de la plateforme agréée pour une société.
 * Aucun contrôle d'accès ici : appelée par syncReceivedInvoices (après
 * requireSocietyActionContext) et par le cron /api/cron/sync-einvoices.
 */
export async function syncReceivedInvoicesForSociety(
  societyId: string,
  siret: string,
  userId = "system"
): Promise<ActionResult<{ created: number; updated: number }>> {
  const pa = getPAClient()!;
  const supabase = getSupabase();
  let created = 0;
  let updated = 0;
  let page = 0;
  let hasMore = true;

  // Récupérer la date du dernier sync pour un polling incrémental
  const lastSync = await prisma.supplierInvoice.findFirst({
    where: { societyId, ppfInvoiceId: { not: null } },
    orderBy: { ppfSyncedAt: "desc" },
    select: { ppfSyncedAt: true },
  });
  const since = lastSync?.ppfSyncedAt?.toISOString();

  while (hasMore) {
    const result = await pa.searchFlows({
      siret,
      statuses: ["MISE_A_DISPOSITION", "RECUE", "REFUSEE", "EN_COURS_DE_PAIEMENT", "PAYEE"],
      dateFrom: since,
      page,
      pageSize: 50,
    });

    const flows = result.flows ?? [];
    if (flows.length < 50) hasMore = false;
    page++;

    for (const flow of flows) {
      const existing = await prisma.supplierInvoice.findFirst({
        where: { ppfInvoiceId: flow.flowId, societyId },
        select: { id: true, ppfStatus: true },
      });

      if (existing) {
        if (existing.ppfStatus !== flow.status) {
          const statusMap: Record<string, "PENDING_REVIEW" | "VALIDATED" | "REJECTED" | "PAID"> = {
            MISE_A_DISPOSITION: "PENDING_REVIEW",
            RECUE: "PENDING_REVIEW",
            REFUSEE: "REJECTED",
            EN_COURS_DE_PAIEMENT: "VALIDATED",
            PAYEE: "PAID",
          };
          await prisma.supplierInvoice.update({
            where: { id: existing.id },
            data: {
              ppfStatus: flow.status,
              ppfSyncedAt: new Date(),
              status: statusMap[flow.status] ?? "PENDING_REVIEW",
            },
          });
          updated++;
        }
        continue;
      }

      // Nouvelle facture — télécharger le fichier
      let storagePath = "";
      let xmlStoragePath: string | null = null;

      const year = new Date(flow.issueDate).getFullYear();
      const safeName = flow.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);

      if (supabase) {
        // Document original (Factur-X PDF ou XML)
        const docBuffer = await pa.downloadFlowDocument(flow.flowId, "Original");
        if (docBuffer) {
          const isXml = flow.format === "UBL" || flow.format === "CII";
          const ext = isXml ? "xml" : "pdf";
          const path = `supplier-invoices/${societyId}/${year}/${safeName}_${flow.flowId}.${ext}`;
          const mime = isXml ? "application/xml" : "application/pdf";
          const { error } = await supabase.storage
            .from(STORAGE_BUCKET)
            .upload(path, docBuffer, { contentType: mime, upsert: false });
          if (!error) {
            if (isXml) xmlStoragePath = path;
            else storagePath = path;
          }
        }

        // Version lisible PDF (si format XML)
        if (flow.format !== "FACTURX") {
          const pdfBuffer = await pa.downloadFlowDocument(flow.flowId, "ReadableView");
          if (pdfBuffer) {
            const pdfPath = `supplier-invoices/${societyId}/${year}/${safeName}_${flow.flowId}.pdf`;
            const { error } = await supabase.storage
              .from(STORAGE_BUCKET)
              .upload(pdfPath, pdfBuffer, { contentType: "application/pdf", upsert: false });
            if (!error) storagePath = pdfPath;
          }
        }
      }

      await prisma.supplierInvoice.create({
        data: {
          societyId,
          invoiceNumber: flow.invoiceNumber,
          invoiceDate: new Date(flow.issueDate),
          dueDate: flow.dueDate ? new Date(flow.dueDate) : null,
          amountTTC: flow.totalTTC,
          currency: flow.currency ?? "EUR",
          supplierName: flow.seller.name,
          supplierSiret: flow.seller.siret ?? null,
          fileName: `${safeName}.${storagePath.endsWith(".xml") ? "xml" : "pdf"}`,
          fileUrl: storagePath,
          storagePath,
          source: "ppf_einvoice",
          ppfInvoiceId: flow.flowId,
          ppfStatus: flow.status,
          ppfSyncedAt: new Date(),
          ...(xmlStoragePath ? { xmlStoragePath } : {}),
          status: "PENDING_REVIEW",
        },
      });
      created++;
    }
  }

  if (created > 0 || updated > 0) {
    await createAuditLog({
      societyId,
      userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: societyId,
      details: { created, updated, source: "ppf_einvoice" },
    });
    revalidatePath("/banque/factures-fournisseurs");
    revalidateSocietyAnalytics(societyId);
  }

  return { success: true, data: { created, updated } };
}
