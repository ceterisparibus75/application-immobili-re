import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { Webhook } from "svix";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/escape-html";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import {
  collectInboundRecipients,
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

export const dynamic = "force-dynamic";

/* ─── Types Resend Inbound (SDK resend 6.x : EmailReceivedEvent) ─────── */

interface ResendEmailReceivedEvent {
  type: string;
  created_at: string;
  data: {
    email_id: string;
    from: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    attachments?: InboundAttachmentMeta[];
  };
}

function verifyResendWebhook(rawBody: string, request: NextRequest): ResendEmailReceivedEvent | null {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[email-inbound] RESEND_WEBHOOK_SECRET non configuré");
    return null;
  }

  const headers = {
    "svix-id": request.headers.get("svix-id") ?? request.headers.get("webhook-id") ?? "",
    "svix-timestamp": request.headers.get("svix-timestamp") ?? request.headers.get("webhook-timestamp") ?? "",
    "svix-signature": request.headers.get("svix-signature") ?? request.headers.get("webhook-signature") ?? "",
  };

  try {
    return new Webhook(secret).verify(rawBody, headers) as ResendEmailReceivedEvent;
  } catch {
    console.error("[email-inbound] Signature webhook invalide");
    return null;
  }
}

/* ─── Route POST ─────────────────────────────────────────────────────── */

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rateLimitResponse = await enforceWebhookRateLimit(request, "email-inbound");
    if (rateLimitResponse) return rateLimitResponse;

    const rawBody = await request.text();

    const event = verifyResendWebhook(rawBody, request);
    if (!event) {
      const status = env.RESEND_WEBHOOK_SECRET ? 401 : 500;
      return NextResponse.json({ error: "Webhook email non autorisé" }, { status });
    }

    if (event.type !== "email.received") {
      return NextResponse.json({ ok: true });
    }

    const { email_id, from, subject, attachments: attachmentsMeta } = event.data;
    const apiKey = env.RESEND_API_KEY;
    const resend = apiKey ? new Resend(apiKey) : null;

    // A226 : la boîte configurée peut figurer à n'importe quelle place (to, cc, bcc).
    const recipients = collectInboundRecipients(event.data);
    let config = recipients.length
      ? await prisma.supplierInboxConfig.findFirst({
          where: { inboxEmail: { in: recipients }, isActive: true },
        })
      : null;
    if (!config && resend) {
      // Transfert ou liste : l'adresse de remise n'est que dans les en-têtes
      // (Delivered-To, X-Original-To), absents du webhook.
      const { data: fullEmail } = await resend.emails.receiving.get(email_id);
      const headerRecipients = collectInboundRecipients({ headers: fullEmail?.headers ?? null }).filter(
        (email) => !recipients.includes(email),
      );
      if (headerRecipients.length) {
        config = await prisma.supplierInboxConfig.findFirst({
          where: { inboxEmail: { in: headerRecipients }, isActive: true },
        });
      }
    }

    if (!config) {
      return NextResponse.json({ ok: true });
    }
    const inboxEmail = config.inboxEmail;

    // A227 : PDF reconnu par son type MIME, son nom ou, pour un type générique, son contenu.
    const candidates = (attachmentsMeta ?? [])
      .map((meta, index) => ({ meta, position: index + 1 }))
      .filter(({ meta }) => isPdfCandidate(meta));

    if (candidates.length === 0) {
      return NextResponse.json({ ok: true, received: 0 });
    }

    // Initialiser les clients
    if (!resend) {
      console.error("[email-inbound] RESEND_API_KEY non configuré");
      return NextResponse.json({ ok: true });
    }

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
      console.error("[email-inbound] Supabase non configuré");
      return NextResponse.json({ ok: true });
    }
    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

    // Récupérer les URLs de téléchargement via l'API Resend
    const { data: attachmentListResponse } = await resend.emails.receiving.attachments.list({
      emailId: email_id,
    });
    const downloadableAttachments: DownloadableAttachment[] = attachmentListResponse?.data ?? [];

    let receivedCount = 0;

    for (const { meta, position } of candidates) {
      try {
        const fileName = inboundAttachmentFileName(meta, position);
        const attachmentKey = inboundAttachmentKey(meta, position);
        const reference = inboundInvoiceReference(email_id, attachmentKey);

        const existing = await prisma.supplierInvoice.findFirst({
          where: {
            societyId: config.societyId,
            source: "email_inbound",
            reference,
          },
          select: { id: true },
        });
        if (existing) {
          continue;
        }

        // A224 : rapprochement par identifiant de pièce jointe, jamais par nom.
        let attachmentInfo = findDownloadableAttachment(meta, downloadableAttachments);
        if (!attachmentInfo?.download_url && meta.id) {
          const { data: single } = await resend.emails.receiving.attachments.get({ emailId: email_id, id: meta.id });
          attachmentInfo = single ?? null;
        }

        if (!attachmentInfo?.download_url) {
          console.error("[email-inbound] Pas de download_url pour", fileName);
          continue;
        }

        // Télécharger le contenu
        const dlRes = await fetch(attachmentInfo.download_url);
        if (!dlRes.ok) {
          console.error("[email-inbound] Téléchargement échoué", fileName, dlRes.status);
          continue;
        }
        const buffer = Buffer.from(await dlRes.arrayBuffer());
        if (!isPdfAttachment(meta, buffer)) {
          continue;
        }

        // Chemin unique par pièce (identifiant Resend) et stable d'une tentative à l'autre.
        const storagePath = inboundStoragePath(config.societyId, email_id, attachmentKey, fileName);

        // Upload dans Supabase Storage
        const { error: uploadError } = await supabase.storage
          .from(bucket)
          .upload(storagePath, buffer, {
            contentType: "application/pdf",
            upsert: true,
          });

        if (uploadError) {
          console.error("[email-inbound] Upload Supabase échoué", uploadError);
          continue;
        }

        // Créer la facture en base
        const invoice = await prisma.supplierInvoice.create({
          data: {
            societyId: config.societyId,
            fileName,
            fileUrl: storagePath,
            storagePath,
            fileSize: buffer.length,
            mimeType: "application/pdf",
            status: "PENDING_REVIEW",
            source: "email_inbound",
            senderEmail: extractEmailAddress(from),
            emailSubject: subject,
            receivedAt: new Date(),
            aiStatus: "pending",
            reference,
            aiRawMetadata: {
              resendEmailId: email_id,
              resendAttachmentId: attachmentKey,
              inboundReceivedAt: event.created_at,
            },
          },
        });

        // Déclencher l'analyse IA en arrière-plan
        const appUrl = env.AUTH_URL ?? "";
        const cronSecret = env.CRON_SECRET ?? "";
        if (appUrl && cronSecret) {
          fetch(`${appUrl}/api/supplier-invoices/${invoice.id}/analyze`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cronSecret}`,
              "Content-Type": "application/json",
            },
          }).catch((err) => {
            console.error("[email-inbound] Déclenchement analyse IA échoué", err);
          });
        }

        receivedCount++;
      } catch (attachErr) {
        console.error("[email-inbound] Erreur traitement pièce jointe", attachErr);
      }
    }

    // Notification email si des destinataires sont configurés
    const notifyEmails = config.notifyEmails ?? [];
    if (receivedCount > 0 && notifyEmails.length > 0) {
      try {
        const appName = env.NEXT_PUBLIC_APP_NAME ?? "MyGestia";
        await resend.emails.send({
          from: `"${appName}" <${env.EMAIL_FROM ?? "noreply@mygestia.immo"}>`,
          to: notifyEmails,
          subject: `[${appName}] ${receivedCount} facture(s) reçue(s) par email`,
          html: `<p>Vous avez reçu ${receivedCount} nouvelle(s) facture(s) fournisseur via l'adresse <strong>${escapeHtml(inboxEmail)}</strong>.</p><p>Expéditeur : ${escapeHtml(extractEmailAddress(from))}<br/>Sujet : ${escapeHtml(subject)}</p>`,
        });
      } catch (mailErr) {
        console.error("[email-inbound] Notification email échouée", mailErr);
      }
    }

    return NextResponse.json({ ok: true, received: receivedCount });
  } catch (err) {
    console.error("[email-inbound] Erreur générale", err);
    // Ne jamais faire échouer un webhook
    return NextResponse.json({ ok: true });
  }
}
