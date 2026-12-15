import { prisma } from "@/lib/prisma";

/**
 * Statut de remise des courriels de facture (Resend), lu pour une page entière en une fois.
 *
 * Avant le 15/12/2026, la liste des factures appelait `/api/invoices/<id>/email-status` une fois
 * par facture envoyée : autant de contrôles d'accès, de lectures et d'écritures que de lignes.
 * Désormais : une lecture groupée des factures de la société, les appels Resend limités en
 * parallèle, et une écriture groupée par statut (`updateMany`) pour mémoriser les changements.
 */

export const EMAIL_STATUS_LABELS: Record<string, string> = {
  delivered: "Livré",
  bounced: "Rejeté",
  spam_complaint: "Spam",
  opened: "Ouvert",
  clicked: "Cliqué",
  sent: "Envoyé",
  queued: "En file",
};

/** Statuts définitifs : déjà mémorisés, inutile d'interroger Resend. */
export const FINAL_EMAIL_STATUSES = new Set(["delivered", "bounced", "spam_complaint"]);

/** Nombre maximal de factures par appel groupé (la liste découpe au-delà). */
export const EMAIL_STATUS_BATCH_LIMIT = 200;

/** Appels Resend simultanés au plus (limite de débit de l'API). */
const RESEND_CONCURRENCY = 4;

export type InvoiceEmailStatus = {
  status: string | null;
  label: string | null;
  sentAt?: Date | null;
};

/** Rend le dernier événement Resend du courriel, ou `null` si Resend ne répond pas. */
export type ResendLastEventLookup = (resendEmailId: string) => Promise<string | null>;

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Statuts de remise des factures `invoiceIds` de la société `societyId` (les identifiants d'une
 * autre société sont ignorés). Une facture sans courriel Resend reçoit `{ status: null }`.
 * `lookup` absent (pas de clé Resend) : seuls les statuts mémorisés sont rendus.
 */
export async function resolveInvoiceEmailStatuses(params: {
  societyId: string;
  invoiceIds: string[];
  lookup: ResendLastEventLookup | null;
}): Promise<Record<string, InvoiceEmailStatus>> {
  const { societyId, lookup } = params;
  const invoiceIds = Array.from(new Set(params.invoiceIds)).slice(0, EMAIL_STATUS_BATCH_LIMIT);
  if (invoiceIds.length === 0) return {};

  const invoices = await prisma.invoice.findMany({
    where: { societyId, id: { in: invoiceIds } },
    select: { id: true, resendEmailId: true, sentAt: true, emailDeliveryStatus: true },
  });

  const result: Record<string, InvoiceEmailStatus> = {};
  const toLookup: typeof invoices = [];
  for (const invoice of invoices) {
    if (!invoice.resendEmailId) {
      result[invoice.id] = { status: null, label: null };
    } else if (invoice.emailDeliveryStatus && FINAL_EMAIL_STATUSES.has(invoice.emailDeliveryStatus)) {
      result[invoice.id] = {
        status: invoice.emailDeliveryStatus,
        label: EMAIL_STATUS_LABELS[invoice.emailDeliveryStatus] ?? invoice.emailDeliveryStatus,
        sentAt: invoice.sentAt,
      };
    } else if (!lookup) {
      result[invoice.id] = { status: null, label: null };
    } else {
      toLookup.push(invoice);
    }
  }

  // Changements à mémoriser, regroupés par nouveau statut : une écriture par statut, pas par facture.
  const changes = new Map<string, string[]>();
  await mapWithConcurrency(toLookup, RESEND_CONCURRENCY, async (invoice) => {
    let rawStatus: string | null = null;
    try {
      rawStatus = await lookup!(invoice.resendEmailId!);
    } catch {
      rawStatus = null;
    }
    if (!rawStatus) {
      // Resend indisponible : on affiche « Envoyé » sans rien mémoriser (comportement antérieur).
      result[invoice.id] = { status: "sent", label: "Envoyé", sentAt: invoice.sentAt };
      return;
    }
    result[invoice.id] = {
      status: rawStatus,
      label: EMAIL_STATUS_LABELS[rawStatus] ?? rawStatus,
      sentAt: invoice.sentAt,
    };
    if (rawStatus !== invoice.emailDeliveryStatus) {
      const ids = changes.get(rawStatus) ?? [];
      ids.push(invoice.id);
      changes.set(rawStatus, ids);
    }
  });

  if (changes.size > 0) {
    try {
      await prisma.$transaction(
        Array.from(changes, ([status, ids]) =>
          prisma.invoice.updateMany({
            where: { societyId, id: { in: ids } },
            data: { emailDeliveryStatus: status },
          })
        )
      );
    } catch (error) {
      // Mémorisation seulement : l'affichage n'en dépend pas.
      console.error("[email-status] mémorisation des statuts", error);
    }
  }

  return result;
}

/** Lecture du dernier événement d'un courriel via le client Resend. */
export function resendLastEventLookup(resend: {
  emails: { get: (id: string) => Promise<{ data: unknown; error: unknown }> };
}): ResendLastEventLookup {
  return async (resendEmailId) => {
    const { data, error } = await resend.emails.get(resendEmailId);
    if (error || !data) return null;
    return (data as { last_event?: string }).last_event ?? "sent";
  };
}
