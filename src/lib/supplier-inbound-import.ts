import { createClient } from "@supabase/supabase-js";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { Resend } from "resend";
import type { SupplierInboundAttachmentStatus } from "@/generated/prisma/client";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { prisma } from "@/lib/prisma";
import {
  extractEmailAddress,
  findDownloadableAttachment,
  inboundAttachmentFileName,
  inboundAttachmentKey,
  inboundInvoiceReference,
  inboundStoragePath,
  isPdfAttachment,
  isPdfCandidate,
  type DownloadableAttachment,
  type InboundAttachmentMeta,
} from "@/lib/supplier-inbound";

/**
 * Registre et import des pièces jointes reçues par courriel (audit Codex du
 * 16/12/2026, A225). Table `SupplierInboundAttachment`, créée par
 * `scripts/20261217_reception_preuves.sql`.
 *
 * 1. À la réception du webhook, chaque pièce candidate est ENREGISTRÉE
 *    (statut RECEIVED) avant toute opération réseau : une ligne par
 *    (société, fournisseur, courriel, pièce) — un webhook rejoué retombe sur
 *    les mêmes lignes.
 * 2. L'import d'une pièce la RÉSERVE d'abord (`updateMany` conditionnel :
 *    RECEIVED ou ERROR → PROCESSING, essai compté ; un PROCESSING bloqué depuis
 *    plus de 10 min peut être repris), télécharge, contrôle le PDF, dépose le
 *    fichier sur un chemin stable (`upsert`), puis crée la facture et marque la
 *    pièce IMPORTED dans une même transaction, sous verrou de ligne
 *    (`FOR UPDATE`) : une pièce n'est jamais importée deux fois.
 * 3. Un échec laisse la pièce en ERROR avec son motif (`lastError`).
 *    Reprise automatique : tâche `/api/cron/supplier-inbound-retry` (toutes les
 *    15 min), au plus `INBOUND_MAX_AUTO_ATTEMPTS` essais, recul croissant.
 *    Reprise manuelle : écran Factures fournisseurs, sans limite d'essais.
 *    Une pièce qui n'est pas un PDF passe en IGNORED (sans reprise).
 */

export const INBOUND_MAX_AUTO_ATTEMPTS = 5;
export const INBOUND_PROCESSING_STALE_MS = 10 * 60 * 1000;
/** Délai avant l'essai automatique suivant : 15 min, 30 min, 1 h, 2 h. */
export function inboundRetryDelayMs(attempts: number): number {
  return 15 * 60 * 1000 * 2 ** Math.max(0, attempts - 1);
}
/** Une pièce restée RECEIVED (webhook interrompu) est reprise après ce délai. */
export const INBOUND_RECEIVED_GRACE_MS = 5 * 60 * 1000;

export type InboundEmail = {
  societyId: string;
  inboxEmail: string;
  emailId: string;
  from: string;
  subject: string;
  receivedAt?: string | null;
  attachments: InboundAttachmentMeta[];
};

type ResendReceivingLike = {
  emails: {
    receiving: {
      attachments: {
        list(options: { emailId: string }): Promise<{ data: { data?: DownloadableAttachment[] } | null; error?: unknown }>;
        get(options: { emailId: string; id: string }): Promise<{ data: DownloadableAttachment | null; error?: unknown }>;
      };
    };
  };
};

export type InboundImportDeps = {
  resend: ResendReceivingLike | null;
  upload: ((path: string, content: Buffer) => Promise<{ error: { message?: string } | null }>) | null;
  fetch: (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  /** Lance l'analyse IA de la facture créée (sans attendre). */
  triggerAnalysis?: (invoiceId: string) => void;
  now?: () => Date;
};

export type InboundImportResult = {
  id: string;
  status: SupplierInboundAttachmentStatus;
  invoiceId?: string | null;
  error?: string | null;
  /** Vrai si CET appel a créé la facture. */
  imported: boolean;
};

class InboundImportError extends Error {}

function formatError(error: unknown): string {
  if (error instanceof InboundImportError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  return `Erreur inattendue : ${message}`.slice(0, 1000);
}

/** Dépendances réelles (Resend, Supabase Storage, analyse IA). Les absentes sont signalées à l'import. */
export function createInboundImportDeps(): InboundImportDeps {
  const resend = env.RESEND_API_KEY ? (new Resend(env.RESEND_API_KEY) as unknown as ResendReceivingLike) : null;
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const upload =
    supabaseUrl && supabaseKey
      ? async (path: string, content: Buffer) => {
          const { error } = await createClient(supabaseUrl, supabaseKey)
            .storage.from(bucket)
            .upload(path, content, { contentType: "application/pdf", upsert: true });
          return { error: error ? { message: error.message } : null };
        }
      : null;
  const appUrl = env.AUTH_URL ?? "";
  const cronSecret = env.CRON_SECRET ?? "";
  return {
    resend,
    upload,
    fetch: (url) => fetch(url),
    triggerAnalysis:
      appUrl && cronSecret
        ? (invoiceId) => {
            fetch(`${appUrl}/api/supplier-invoices/${invoiceId}/analyze`, {
              method: "POST",
              headers: { Authorization: `Bearer ${cronSecret}`, "Content-Type": "application/json" },
            }).catch((err) => console.error("[supplier-inbound] Déclenchement analyse IA échoué", err));
          }
        : undefined,
  };
}

/**
 * Enregistre les pièces candidates d'un courriel (idempotent). Lève une erreur
 * si la base est indisponible : le webhook répond alors 500 et Resend renvoie
 * le courriel — rien n'est perdu.
 */
export async function registerInboundAttachments(email: InboundEmail): Promise<string[]> {
  const ids: string[] = [];
  const sender = extractEmailAddress(email.from)?.trim().toLowerCase();
  const box = await prisma.supplierInboxConfig.findUnique({
    where: { societyId: email.societyId }, select: { trustedSenders: true, isActive: true, inboxEmail: true },
  });
  const held = !sender || !box?.isActive || box.inboxEmail !== email.inboxEmail || !box.trustedSenders?.includes(sender);
  const receivedAt = email.receivedAt ? new Date(email.receivedAt) : null;
  for (const [index, meta] of email.attachments.entries()) {
    if (!isPdfCandidate(meta)) continue;
    const position = index + 1;
    const attachmentKey = inboundAttachmentKey(meta, position);
    const record = await prisma.supplierInboundAttachment.upsert({
      where: {
        societyId_provider_emailId_attachmentKey: {
          societyId: email.societyId,
          provider: "resend",
          emailId: email.emailId,
          attachmentKey,
        },
      },
      create: {
        societyId: email.societyId,
        provider: "resend",
        emailId: email.emailId,
        attachmentKey,
        position,
        fileName: inboundAttachmentFileName(meta, position),
        contentType: meta.content_type ?? null,
        inboxEmail: email.inboxEmail,
        senderEmail: sender || null,
        senderReviewRequired: held,
        emailSubject: email.subject ?? null,
        emailReceivedAt: receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt : null,
      },
      update: {},
      select: { id: true, senderReviewRequired: true },
    });
    if (!record.senderReviewRequired) ids.push(record.id);
  }
  return ids;
}

/** Statuts réservables : reçue, en erreur, ou en cours mais bloquée. */
function claimWhere(id: string, now: Date) {
  return {
    id,
    senderReviewRequired: false,
    OR: [
      { status: { in: ["RECEIVED", "ERROR"] as SupplierInboundAttachmentStatus[] } },
      { status: "PROCESSING" as SupplierInboundAttachmentStatus, lastAttemptAt: { lt: new Date(now.getTime() - INBOUND_PROCESSING_STALE_MS) } },
    ],
  };
}

async function locateDownload(
  deps: InboundImportDeps,
  record: { emailId: string; attachmentKey: string; position: number },
): Promise<string> {
  if (!deps.resend) throw new InboundImportError("Messagerie Resend non configurée (RESEND_API_KEY) : téléchargement impossible.");
  const { data: listResponse, error: listError } = await deps.resend.emails.receiving.attachments.list({ emailId: record.emailId });
  const list = listResponse?.data ?? [];
  const isRealId = !record.attachmentKey.startsWith("cid-") && !record.attachmentKey.startsWith("rang-");
  let found = findDownloadableAttachment(
    isRealId
      ? { id: record.attachmentKey }
      : record.attachmentKey.startsWith("cid-")
        ? { content_id: record.attachmentKey.slice(4) }
        : {},
    list,
  );
  if (!found && record.attachmentKey.startsWith("rang-")) found = list[record.position - 1] ?? null;
  if (!found?.download_url && isRealId) {
    const { data: single } = await deps.resend.emails.receiving.attachments.get({ emailId: record.emailId, id: record.attachmentKey });
    found = single ?? null;
  }
  if (!found?.download_url) {
    if (listError) throw new InboundImportError("Liste des pièces jointes indisponible chez Resend : nouvel essai prévu.");
    throw new InboundImportError("Pièce jointe introuvable chez Resend (lien de téléchargement absent).");
  }
  return found.download_url;
}

/**
 * Importe une pièce enregistrée. Ne lève pas : le résultat dit ce qui s'est
 * passé, et la pièce porte son statut et son motif.
 */
export async function importInboundAttachment(id: string, deps: InboundImportDeps): Promise<InboundImportResult> {
  const now = deps.now?.() ?? new Date();
  const claimed = await prisma.supplierInboundAttachment.updateMany({
    where: claimWhere(id, now),
    data: { status: "PROCESSING", attempts: { increment: 1 }, lastAttemptAt: now },
  });
  const record = await prisma.supplierInboundAttachment.findUnique({ where: { id } });
  if (!record) return { id, status: "ERROR", error: "Pièce introuvable", imported: false };
  if (claimed.count === 0) {
    // Déjà importée, écartée ou en cours ailleurs : rien à faire.
    return { id, status: record.status, invoiceId: record.supplierInvoiceId, error: record.lastError, imported: false };
  }

  try {
    if (!deps.upload) throw new InboundImportError("Stockage des fichiers non configuré (Supabase) : import impossible.");
    const url = await locateDownload(deps, record);
    const response = await deps.fetch(url);
    if (!response.ok) throw new InboundImportError(`Téléchargement de la pièce refusé (HTTP ${response.status}).`);
    const buffer = Buffer.from(await response.arrayBuffer());

    if (!isPdfAttachment({ content_type: record.contentType }, buffer)) {
      await prisma.supplierInboundAttachment.updateMany({
        where: { id, status: "PROCESSING" },
        data: { status: "IGNORED", lastError: "La pièce jointe n'est pas un PDF : elle a été écartée." },
      });
      return { id, status: "IGNORED", error: "La pièce jointe n'est pas un PDF", imported: false };
    }

    const storagePath = inboundStoragePath(record.societyId, record.emailId, record.attachmentKey, record.fileName);
    const { error: uploadError } = await deps.upload(storagePath, buffer);
    if (uploadError) throw new InboundImportError(`Enregistrement du fichier impossible : ${uploadError.message ?? "erreur du stockage"}.`);

    const reference = inboundInvoiceReference(record.emailId, record.attachmentKey);
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierInboundAttachment" WHERE id = ${id} FOR UPDATE`;
      const locked = await tx.supplierInboundAttachment.findUnique({
        where: { id },
        select: { status: true, supplierInvoiceId: true },
      });
      if (locked?.supplierInvoiceId) return { invoiceId: locked.supplierInvoiceId, created: false };

      // Facture déjà créée par l'ancien traitement (même référence) : rattachée, pas recréée.
      const existing = await tx.supplierInvoice.findFirst({
        where: { societyId: record.societyId, source: "email_inbound", reference },
        select: { id: true },
      });
      const invoiceId =
        existing?.id ??
        (
          await tx.supplierInvoice.create({
            data: {
              societyId: record.societyId,
              fileName: record.fileName,
              fileUrl: storagePath,
              storagePath,
              fileSize: buffer.length,
              mimeType: "application/pdf",
              status: "PENDING_REVIEW",
              source: "email_inbound",
              senderEmail: record.senderEmail,
              emailSubject: record.emailSubject,
              receivedAt: record.emailReceivedAt ?? record.createdAt,
              aiStatus: "pending",
              reference,
              aiRawMetadata: {
                resendEmailId: record.emailId,
                resendAttachmentId: record.attachmentKey,
                inboundReceivedAt: record.emailReceivedAt?.toISOString() ?? null,
                inboundAttachmentId: id,
              },
            },
            select: { id: true },
          })
        ).id;
      await tx.supplierInboundAttachment.update({
        where: { id },
        data: { status: "IMPORTED", supplierInvoiceId: invoiceId, importedAt: now, storagePath, lastError: null },
      });
      return { invoiceId, created: !existing };
    });

    if (outcome.created) deps.triggerAnalysis?.(outcome.invoiceId);
    return { id, status: "IMPORTED", invoiceId: outcome.invoiceId, imported: outcome.created };
  } catch (error) {
    const message = formatError(error);
    console.error("[supplier-inbound] Import en échec", id, message);
    await prisma.supplierInboundAttachment.updateMany({
      where: { id, status: "PROCESSING" },
      data: { status: "ERROR", lastError: message },
    });
    return { id, status: "ERROR", error: message, imported: false };
  }
}

/** Pièces à reprendre automatiquement maintenant (essais restants et recul écoulé). */
export async function findDueInboundAttachments(now: Date, limit = 20): Promise<string[]> {
  const candidates = await prisma.supplierInboundAttachment.findMany({
    where: {
      senderReviewRequired: false,
      attempts: { lt: INBOUND_MAX_AUTO_ATTEMPTS },
      status: { in: ["RECEIVED", "ERROR", "PROCESSING"] },
      // Société de démonstration exclue des tâches planifiées (A264).
      society: NOT_DEMO_SOCIETY,
    },
    orderBy: [{ lastAttemptAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: limit * 5,
    select: { id: true, status: true, attempts: true, lastAttemptAt: true, createdAt: true },
  });
  const due = candidates.filter((row) => {
    const t = now.getTime();
    if (row.status === "RECEIVED") return t - (row.lastAttemptAt ?? row.createdAt).getTime() >= INBOUND_RECEIVED_GRACE_MS;
    if (row.status === "PROCESSING") return !!row.lastAttemptAt && t - row.lastAttemptAt.getTime() >= INBOUND_PROCESSING_STALE_MS;
    return !row.lastAttemptAt || t - row.lastAttemptAt.getTime() >= inboundRetryDelayMs(row.attempts);
  });
  return due.slice(0, limit).map((row) => row.id);
}

/** Courriel aux adresses de notification de la boîte (best effort). */
export async function notifyInboundImported(input: {
  notifyEmails: string[];
  inboxEmail: string;
  count: number;
  from?: string | null;
  subject?: string | null;
}): Promise<void> {
  if (input.count <= 0 || input.notifyEmails.length === 0 || !env.RESEND_API_KEY) return;
  try {
    const appName = env.NEXT_PUBLIC_APP_NAME ?? "MyGestia";
    const details =
      input.from || input.subject
        ? `<p>Expéditeur : ${escapeHtml(input.from ? extractEmailAddress(input.from) : "—")}<br/>Sujet : ${escapeHtml(input.subject ?? "—")}</p>`
        : "";
    await new Resend(env.RESEND_API_KEY).emails.send({
      from: `"${appName}" <${env.EMAIL_FROM ?? "noreply@mygestia.immo"}>`,
      to: input.notifyEmails,
      subject: `[${appName}] ${input.count} facture(s) reçue(s) par email`,
      html: `<p>Vous avez reçu ${input.count} nouvelle(s) facture(s) fournisseur via l'adresse <strong>${escapeHtml(input.inboxEmail)}</strong>.</p>${details}`,
    });
  } catch (error) {
    console.error("[supplier-inbound] Notification email échouée", error);
  }
}
