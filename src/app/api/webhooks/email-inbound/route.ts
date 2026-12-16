import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { Webhook } from "svix";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import { collectInboundRecipients, type InboundAttachmentMeta } from "@/lib/supplier-inbound";
import {
  createInboundImportDeps,
  importInboundAttachment,
  notifyInboundImported,
  registerInboundAttachments,
} from "@/lib/supplier-inbound-import";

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

/**
 * Secret du webhook de réception : Resend attribue un secret de signature par
 * webhook. Celui de `email.received` peut donc différer de celui des événements
 * de distribution (`/api/webhooks/resend`, RESEND_WEBHOOK_SECRET) : il se
 * déclare dans RESEND_INBOUND_WEBHOOK_SECRET, et à défaut RESEND_WEBHOOK_SECRET
 * sert aux deux (configuration antérieure à un webhook distinct).
 */
function inboundWebhookSecret(): string | undefined {
  return env.RESEND_INBOUND_WEBHOOK_SECRET || env.RESEND_WEBHOOK_SECRET || undefined;
}

function verifyResendWebhook(rawBody: string, request: NextRequest): ResendEmailReceivedEvent | null {
  const secret = inboundWebhookSecret();
  if (!secret) {
    console.error("[email-inbound] ni RESEND_INBOUND_WEBHOOK_SECRET ni RESEND_WEBHOOK_SECRET configuré");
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

/**
 * Code HTTP (A225) : Resend (Svix) renvoie un webhook tant qu'il ne reçoit pas
 * de 2xx, avec un calendrier espacé qui s'arrête au bout de quelques jours et
 * peut désactiver un point d'accès qui échoue durablement. Un 5xx pour une
 * seule pièce en échec ferait renvoyer tout le courriel et dépendrait de ce
 * calendrier extérieur. Choix : 500 tant que les pièces ne sont pas
 * ENREGISTRÉES (base indisponible : rien ne serait repris) ; 200 dès qu'elles
 * le sont, chaque échec ultérieur (téléchargement, stockage, création) étant
 * repris par la tâche `supplier-inbound-retry` et depuis l'écran Factures
 * fournisseurs. Le corps de la réponse dit ce qui a été importé ou est en erreur.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const rateLimitResponse = await enforceWebhookRateLimit(request, "email-inbound");
  if (rateLimitResponse) return rateLimitResponse;

  const rawBody = await request.text();

  const event = verifyResendWebhook(rawBody, request);
  if (!event) {
    const status = inboundWebhookSecret() ? 401 : 500;
    return NextResponse.json({ error: "Webhook email non autorisé" }, { status });
  }

  if (event.type !== "email.received") {
    return NextResponse.json({ ok: true });
  }

  const { email_id, from, subject, attachments: attachmentsMeta } = event.data;
  const deps = createInboundImportDeps();

  // Étape 1 — boîte(s) destinataire(s) et enregistrement des pièces. Une
  // erreur ici remonte en 500 : Resend renverra le courriel.
  let registered: Array<{ config: { societyId: string; inboxEmail: string; notifyEmails: string[] }; ids: string[] }>;
  try {
    // A226 : la boîte configurée peut figurer à n'importe quelle place (to, cc, bcc).
    const recipients = collectInboundRecipients(event.data);
    let configs = recipients.length
      ? await prisma.supplierInboxConfig.findMany({
          where: { inboxEmail: { in: recipients }, isActive: true },
        })
      : [];
    if (configs.length === 0 && env.RESEND_API_KEY) {
      // Transfert ou liste : l'adresse de remise n'est que dans les en-têtes
      // (Delivered-To, X-Original-To), absents du webhook.
      const { data: fullEmail } = await new Resend(env.RESEND_API_KEY).emails.receiving.get(email_id);
      const headerRecipients = collectInboundRecipients({ headers: fullEmail?.headers ?? null }).filter(
        (email) => !recipients.includes(email),
      );
      if (headerRecipients.length) {
        configs = await prisma.supplierInboxConfig.findMany({
          where: { inboxEmail: { in: headerRecipients }, isActive: true },
        });
      }
    }

    if (configs.length === 0) {
      return NextResponse.json({ ok: true });
    }

    registered = [];
    for (const config of configs) {
      const ids = await registerInboundAttachments({
        societyId: config.societyId,
        inboxEmail: config.inboxEmail,
        emailId: email_id,
        from,
        subject,
        receivedAt: event.created_at,
        attachments: attachmentsMeta ?? [],
      });
      registered.push({ config, ids });
    }
  } catch (err) {
    console.error("[email-inbound] Enregistrement des pièces impossible", err);
    return NextResponse.json(
      { error: "Réception non enregistrée : le courriel sera renvoyé par la messagerie" },
      { status: 500 },
    );
  }

  // Étape 2 — import de chaque pièce enregistrée. Un échec reste enregistré
  // (statut ERROR et motif) et sera repris ; il n'empêche pas l'accusé de réception.
  let receivedCount = 0;
  let errorCount = 0;
  let ignoredCount = 0;
  for (const { config, ids } of registered) {
    let importedForInbox = 0;
    for (const id of ids) {
      try {
        const result = await importInboundAttachment(id, deps);
        if (result.imported) importedForInbox++;
        if (result.status === "ERROR") errorCount++;
        if (result.status === "IGNORED") ignoredCount++;
      } catch (err) {
        // importInboundAttachment ne lève pas ; garde-fou : la pièce reste enregistrée et sera reprise.
        errorCount++;
        console.error("[email-inbound] Import interrompu", id, err);
      }
    }
    receivedCount += importedForInbox;
    await notifyInboundImported({
      notifyEmails: config.notifyEmails ?? [],
      inboxEmail: config.inboxEmail,
      count: importedForInbox,
      from,
      subject,
    });
  }

  return NextResponse.json({ ok: true, received: receivedCount, errors: errorCount, ignored: ignoredCount });
}
