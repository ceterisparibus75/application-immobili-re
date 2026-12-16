// Réception des factures électroniques (plateforme agréée) — module serveur
// interne, volontairement hors "use server" : pas de contrôle d'accès ici,
// la fonction ne doit pas être exposée comme Server Action.
//
// Audit Codex du 17/12/2026 :
// - A107 : synchronisation société par société avec le jeton OAuth de la
//   société ; filtre du destinataire appliqué par le client (l'API SUPER PDP ne
//   filtre pas par SIRET) puis contrôlé de nouveau avant l'enregistrement. Une
//   facture dont l'acheteur n'est pas la société n'est pas enregistrée, elle
//   est journalisée.
// - A108 : pagination par le vrai curseur (`starting_after_id` = identifiant
//   de la dernière facture lue), relecture idempotente (`ppfInvoiceId` unique).
//   Contre-audit du 19/12/2026 : au-delà de SYNC_MAX_PAGES pages, le curseur
//   atteint est mémorisé par société (registre du journal d'audit, entité
//   `SYNC_CURSOR_ENTITY`, sans changement de schéma) et le passage suivant
//   reprend à cet endroit ; une fois la fin de liste atteinte, le curseur est
//   effacé et le passage d'après repart du début (mise à jour des statuts).
// - A109 : une facture reçue déjà « Encaissée » (fr:212) est créée au statut
//   payé, comme le fait la synchronisation d'une facture existante.
// - A110 : statuts par table exacte (`pa-client.ts`), transitions monotones :
//   jamais de retour d'un état payé vers un état non payé par synchronisation,
//   sauf refus ou rejet explicite.

import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { getPAClient, type Flow, type FlowStatus } from "@/lib/pa-client";
import {
  advanceFlowStatus,
  FLOW_STATUSES,
  flowMatchesRecipient,
  nextSupplierStatus,
  supplierStatusForFlow,
} from "@/lib/einvoicing-flow-rules";
import { getSocietyAccessToken } from "@/lib/pa-oauth";
import { env } from "@/lib/env";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

const STORAGE_BUCKET = "documents";
/** Taille de page demandée à la plateforme (maximum de l'API : 1 000). */
export const SYNC_PAGE_SIZE = 100;
/** Garde-fou : nombre maximal de pages lues par passage (10 000 factures). */
export const SYNC_MAX_PAGES = 100;
/**
 * Registre du curseur de reprise : une ligne AuditLog par mémorisation
 * (`entity` = cette constante, `entityId` = société), la plus récente fait foi
 * — même procédé que l'instantané du résumé quotidien (`daily-digest.ts`).
 */
export const SYNC_CURSOR_ENTITY = "EInvoicingSyncCursor";

type SyncResumePoint = { cursor: string | null; siret: string | null };

/** Curseur de reprise mémorisé pour cette société et ce SIRET (null : début de liste). */
async function loadResumeCursor(societyId: string, siret: string): Promise<SyncResumePoint> {
  const last = await prisma.auditLog.findFirst({
    where: { societyId, entity: SYNC_CURSOR_ENTITY, entityId: societyId },
    orderBy: { createdAt: "desc" },
    select: { details: true },
  });
  const details = (last?.details ?? null) as { cursor?: unknown; siret?: unknown } | null;
  const cursor = typeof details?.cursor === "string" && details.cursor ? details.cursor : null;
  const savedSiret = typeof details?.siret === "string" ? details.siret : null;
  // SIRET changé : l'ancien curseur ne vaut plus, reprise du début.
  return { cursor: savedSiret === siret ? cursor : null, siret: savedSiret };
}

async function saveResumeCursor(societyId: string, siret: string, cursor: string | null, pages: number): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        societyId,
        action: "UPDATE",
        entity: SYNC_CURSOR_ENTITY,
        entityId: societyId,
        details: { cursor, siret, pages },
      },
    });
  } catch (error) {
    // Échec de mémorisation : le passage suivant repartira du début (lecture idempotente).
    console.error(`[einvoicing-sync] Société ${societyId} : curseur de reprise non mémorisé`, error);
  }
}

function getSupabase() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

function isPdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString("latin1") === "%PDF";
}

/** Paiement constaté par la plateforme (statut « Encaissée », fr:212). */
function paidData(flow: Flow) {
  const paidAt = flow.paidAt ? new Date(flow.paidAt) : null;
  return {
    paymentStatus: "CONFIRMED" as const,
    ...(paidAt && !Number.isNaN(paidAt.getTime()) ? { paymentExecutedAt: paidAt } : {}),
  };
}

/**
 * Synchronise les factures reçues de la plateforme agréée pour une société.
 * Aucun contrôle d'accès ici : appelée par syncReceivedInvoices (après
 * requireSocietyActionContext) et par le cron /api/cron/sync-einvoices, qui
 * l'appelle société par société.
 */
export async function syncReceivedInvoicesForSociety(
  societyId: string,
  siret: string,
  userId = "system"
): Promise<ActionResult<{ created: number; updated: number; skipped: number }>> {
  const pa = getPAClient()!;
  const supabase = getSupabase();
  let created = 0;
  let updated = 0;
  let skipped = 0;

  // Jeton OAuth propre à la société (A107). Sans jeton (société pas encore
  // connectée), les identifiants globaux de la plateforme sont utilisés : le
  // contrôle du destinataire ci-dessous écarte alors toute facture d'une autre
  // société.
  const token = (await getSocietyAccessToken(societyId)) ?? undefined;
  if (!token) {
    console.warn(`[einvoicing-sync] Société ${societyId} : aucun jeton SUPER PDP, identifiants globaux utilisés`);
  }

  async function syncFlow(flow: Flow): Promise<"created" | "updated" | "unchanged" | "skipped"> {
    // Contrôle du destinataire avant tout enregistrement (A107), même si le
    // client l'a déjà appliqué.
    if (flow.direction === "out" || !flowMatchesRecipient(flow, siret)) {
      console.warn(
        `[einvoicing-sync] Société ${societyId} : facture ${flow.invoiceNumber || flow.flowId} (SUPER PDP ${flow.flowId}) non enregistrée — destinataire ${(flow.buyer?.identifiers ?? []).join(", ") || "inconnu"} différent de ${siret}`
      );
      return "skipped";
    }

    // `ppfInvoiceId` est unique : la relecture d'une facture est idempotente.
    const existing = await prisma.supplierInvoice.findUnique({
      where: { ppfInvoiceId: flow.flowId },
      select: { id: true, societyId: true, ppfStatus: true, status: true },
    });

    if (existing) {
      if (existing.societyId !== societyId) {
        console.warn(
          `[einvoicing-sync] Facture SUPER PDP ${flow.flowId} déjà rattachée à une autre société : ignorée pour ${societyId}`
        );
        return "skipped";
      }
      // Statut de la plateforme monotone lui aussi : un ancien événement relu
      // ne fait pas revenir « PAYEE » à « RECUE ».
      const known = (FLOW_STATUSES as readonly string[]).includes(existing.ppfStatus ?? "")
        ? (existing.ppfStatus as FlowStatus)
        : null;
      const ppfStatus = advanceFlowStatus(known, flow.status);
      const nextStatus = nextSupplierStatus(existing.status, supplierStatusForFlow(ppfStatus));
      if (existing.ppfStatus === ppfStatus && !nextStatus) return "unchanged";
      if (existing.status === "PAID" && nextStatus === "REJECTED") {
        console.warn(`[einvoicing-sync] Facture SUPER PDP ${flow.flowId} payée puis ${ppfStatus} par la plateforme`);
      }
      await prisma.supplierInvoice.update({
        where: { id: existing.id },
        data: {
          ppfStatus,
          ppfSyncedAt: new Date(),
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(nextStatus === "PAID" ? paidData(flow) : {}),
        },
      });
      return "updated";
    }

    // Nouvelle facture — télécharger le fichier avec le jeton de la société
    let storagePath = "";
    let xmlStoragePath: string | null = null;

    const issued = new Date(flow.issueDate);
    const validIssued = !Number.isNaN(issued.getTime());
    const year = validIssued ? issued.getFullYear() : new Date().getFullYear();
    const safeName = (flow.invoiceNumber || flow.flowId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);

    if (supabase) {
      // Document original (Factur-X PDF, ou XML CII / UBL)
      const docBuffer = await pa.downloadFlowDocument(flow.flowId, "Original", token);
      let originalIsPdf = false;
      if (docBuffer) {
        originalIsPdf = isPdf(docBuffer);
        const ext = originalIsPdf ? "pdf" : "xml";
        const path = `supplier-invoices/${societyId}/${year}/${safeName}_${flow.flowId}.${ext}`;
        const { error } = await supabase.storage
          .from(STORAGE_BUCKET)
          .upload(path, docBuffer, { contentType: originalIsPdf ? "application/pdf" : "application/xml", upsert: false });
        if (!error) {
          if (originalIsPdf) storagePath = path;
          else xmlStoragePath = path;
        }
      }

      // Version lisible PDF (si l'original n'est pas un PDF)
      if (!originalIsPdf) {
        const pdfBuffer = await pa.downloadFlowDocument(flow.flowId, "ReadableView", token);
        if (pdfBuffer) {
          const pdfPath = `supplier-invoices/${societyId}/${year}/${safeName}_${flow.flowId}.pdf`;
          const { error } = await supabase.storage
            .from(STORAGE_BUCKET)
            .upload(pdfPath, pdfBuffer, { contentType: "application/pdf", upsert: false });
          if (!error) storagePath = pdfPath;
        }
      }
    }

    // Statut initial d'après la plateforme (A109) : une facture déjà
    // encaissée n'est plus créée « en attente de validation ».
    const initialStatus = supplierStatusForFlow(flow.status);
    try {
      await prisma.supplierInvoice.create({
        data: {
          societyId,
          invoiceNumber: flow.invoiceNumber || null,
          invoiceDate: validIssued ? issued : null,
          dueDate: flow.dueDate ? new Date(flow.dueDate) : null,
          amountTTC: flow.totalTTC,
          currency: flow.currency ?? "EUR",
          supplierName: flow.seller.name || null,
          supplierSiret: flow.seller.siret ?? null,
          fileName: `${safeName}.${!storagePath && xmlStoragePath ? "xml" : "pdf"}`,
          fileUrl: storagePath,
          storagePath,
          source: "ppf_einvoice",
          ppfInvoiceId: flow.flowId,
          ppfStatus: flow.status,
          ppfSyncedAt: new Date(),
          ...(xmlStoragePath ? { xmlStoragePath } : {}),
          status: initialStatus,
          ...(initialStatus === "PAID" ? paidData(flow) : {}),
        },
      });
    } catch (error) {
      // Créée entre-temps par un passage simultané : relecture idempotente.
      if (isUniqueViolation(error)) return "unchanged";
      throw error;
    }
    return "created";
  }

  // Reprise là où le passage précédent s'est arrêté (plafond de pages atteint).
  const resume = await loadResumeCursor(societyId, siret);
  let cursor: string | undefined = resume.cursor ?? undefined;
  let reachedEnd = false;
  let pagesRead = 0;
  for (let pageIndex = 0; pageIndex < SYNC_MAX_PAGES; pageIndex++) {
    const result = await pa.searchFlows(
      { siret, direction: "in", startingAfterId: cursor, limit: SYNC_PAGE_SIZE },
      token
    );

    for (const rejected of result.excluded ?? []) {
      skipped++;
      console.warn(
        `[einvoicing-sync] Société ${societyId} : facture ${rejected.invoiceNumber || rejected.flowId} (SUPER PDP ${rejected.flowId}) non enregistrée — ${rejected.reason}`
      );
    }

    for (const flow of result.flows ?? []) {
      const outcome = await syncFlow(flow);
      if (outcome === "created") created++;
      else if (outcome === "updated") updated++;
      else if (outcome === "skipped") skipped++;
    }

    pagesRead++;
    if (!result.hasMore || !result.nextCursor || result.nextCursor === cursor) {
      reachedEnd = true;
      break;
    }
    cursor = result.nextCursor;
    if (pageIndex === SYNC_MAX_PAGES - 1) {
      console.warn(`[einvoicing-sync] Société ${societyId} : ${SYNC_MAX_PAGES} pages lues, suite au prochain passage`);
    }
  }

  // Plafond atteint : le prochain passage reprend après la dernière facture
  // lue. Fin de liste : curseur effacé (s'il y en avait un), le prochain
  // passage repart du début.
  if (!reachedEnd && cursor) {
    await saveResumeCursor(societyId, siret, cursor, pagesRead);
  } else if (reachedEnd && resume.cursor) {
    await saveResumeCursor(societyId, siret, null, pagesRead);
  }

  if (created > 0 || updated > 0) {
    await createAuditLog({
      societyId,
      userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: societyId,
      details: { created, updated, skipped, source: "ppf_einvoice" },
    });
    revalidatePath("/banque/factures-fournisseurs");
    revalidateSocietyAnalytics(societyId);
  }

  return { success: true, data: { created, updated, skipped } };
}
