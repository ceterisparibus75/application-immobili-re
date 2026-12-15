import type { Prisma } from "@/generated/prisma/client";
import { invoicePaidAmount } from "@/lib/invoice-outstanding";
import { prisma } from "@/lib/prisma";
import { getPAClient, PAClientError } from "@/lib/pa-client";
import { getSocietyAccessToken } from "@/lib/pa-oauth";
import { withRetry } from "@/lib/retryable";

/** Types de facture qui ne donnent jamais lieu à un statut « Encaissée ». */
const NON_ENCAISSABLES = ["AVOIR", "QUITTANCE", "DEPOT_DE_GARANTIE"] as const;

/** Nombre maximal de statuts envoyés par passage de la tâche horaire. */
export const PAYMENT_REPORT_BATCH = 200;
/** Essais (passages de la tâche) au-delà desquels l'envoi est abandonné et signalé. */
export const PAYMENT_REPORT_MAX_ATTEMPTS = 10;
/** Recul du premier nouvel essai, doublé à chaque échec. */
export const PAYMENT_REPORT_BASE_DELAY_MS = 60 * 60 * 1000;
/** Recul maximal entre deux essais. */
export const PAYMENT_REPORT_MAX_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
/** Réponses 429 consécutives qui interrompent le passage (limite de débit atteinte). */
export const PAYMENT_REPORT_RATE_LIMIT_STOP = 3;

/**
 * Erreur temporaire de la plateforme (A111, audit Codex du 17/12/2026) :
 * 429 (trop de requêtes), 5xx, ou erreur réseau / autre que HTTP. Les autres
 * réponses 4xx sont des refus définitifs.
 */
export function isTransientPaError(error: unknown): boolean {
  if (error instanceof PAClientError) return error.status === 429 || error.status >= 500;
  return true;
}

/** Date du prochain essai après l'échec n° `attempts` (1 = premier échec). */
export function nextPaymentReportAttemptAt(now: Date, attempts: number): Date {
  const delay = Math.min(
    PAYMENT_REPORT_BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1),
    PAYMENT_REPORT_MAX_DELAY_MS
  );
  return new Date(now.getTime() + delay);
}

/**
 * Répartit le lot entre les sociétés à tour de rôle (A112) : une société aux
 * nombreuses factures en échec ne prive plus les autres de leur envoi.
 */
export function pickFairly<T extends { societyId: string }>(queues: T[][], limit: number): T[] {
  const picked: T[] = [];
  const positions = queues.map(() => 0);
  let progressed = true;
  while (picked.length < limit && progressed) {
    progressed = false;
    for (let q = 0; q < queues.length && picked.length < limit; q++) {
      const item = queues[q][positions[q]];
      if (!item) continue;
      picked.push(item);
      positions[q]++;
      progressed = true;
    }
  }
  return picked;
}

function errorText(err: unknown): string {
  if (err instanceof PAClientError) return `${err.status} : ${err.body}`;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Envoie le statut « Encaissée » (fr:212) pour chaque facture émise transmise à
 * la plateforme agréée et entièrement payée. Sans détail, SUPER PDP retient le
 * total de la facture comme montant encaissé (référence OpenAPI, invoice_events) :
 * on n'envoie donc le statut qu'une fois la facture soldée, jamais sur un
 * paiement partiel.
 *
 * File d'envoi (audit Codex du 17/12/2026, A111 et A112) :
 * - un refus définitif (4xx hors 429) est conservé sur la facture et arrête les
 *   nouveaux essais ;
 * - une erreur temporaire (429, 5xx, réseau) est retentée une fois dans le
 *   passage (`withRetry`), puis reportée avec un recul exponentiel par facture
 *   (`einvoicePaymentReportAttempts`, `einvoicePaymentReportNextAt` : 1 h, 2 h,
 *   4 h… 7 jours au plus) ; au-delà de `PAYMENT_REPORT_MAX_ATTEMPTS` essais,
 *   l'envoi est abandonné et signalé sur la facture ;
 * - seules les factures dues (jamais essayées ou dont le prochain essai est
 *   passé) sont lues, triées par date puis identifiant, et le lot est réparti à
 *   tour de rôle entre les sociétés : des échecs persistants ne bloquent plus
 *   les factures suivantes.
 */
export async function reportCollectedInvoices(now: Date = new Date()): Promise<{
  reported: number;
  refused: number;
  failed: number;
}> {
  const pa = getPAClient();
  if (!pa) return { reported: 0, refused: 0, failed: 0 };

  const where: Prisma.InvoiceWhereInput = {
    status: "PAYE",
    totalTTC: { gt: 0 },
    payments: { some: { amount: { gt: 0 } } },
    einvoiceXmlUrl: { not: null },
    NOT: [{ einvoiceXmlUrl: { startsWith: "invoices/" } }],
    invoiceType: { notIn: [...NON_ENCAISSABLES] },
    einvoicePaymentReportedAt: null,
    einvoicePaymentReportError: null,
    // Éléments dus seulement (A112) : une facture en recul n'occupe plus le lot.
    OR: [{ einvoicePaymentReportNextAt: null }, { einvoicePaymentReportNextAt: { lte: now } }],
  };

  // Le statut PAYE peut provenir d'un avoir. Le 212 sans détail représente
  // le TTC entier. Parcourir les pages pour ne pas bloquer les factures suivantes.
  const page = (societyId: string, cursor?: string) => prisma.invoice.findMany({
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    where: { ...where, societyId },
    select: { id: true, societyId: true, einvoiceXmlUrl: true, invoiceNumber: true,
      totalTTC: true, einvoicePaymentReportAttempts: true, payments: { select: { amount: true } } },
    // Tri déterministe : les factures jamais essayées passent avant celles
    // déjà en échec, puis date d'émission et identifiant.
    orderBy: [{ einvoicePaymentReportAttempts: "asc" }, { issueDate: "asc" }, { id: "asc" }],
    take: PAYMENT_REPORT_BATCH,
  });
  type Row = Awaited<ReturnType<typeof page>>[number];

  const societies = ((await prisma.invoice.groupBy({
    by: ["societyId"],
    where,
    orderBy: { societyId: "asc" },
  })) ?? []).map((row) => row.societyId);

  const queues: Row[][] = [];
  for (const societyId of societies) {
    const queue: Row[] = [];
    let cursor: string | undefined;
    while (queue.length < PAYMENT_REPORT_BATCH) {
      const rows = await page(societyId, cursor);
      for (const row of rows) {
        if (row.totalTTC > 0 && invoicePaidAmount(row) >= row.totalTTC) queue.push(row);
        if (queue.length === PAYMENT_REPORT_BATCH) break;
      }
      if (rows.length < PAYMENT_REPORT_BATCH) break;
      cursor = rows[rows.length - 1].id;
    }
    queues.push(queue);
  }
  const invoices = pickFairly(queues, PAYMENT_REPORT_BATCH);

  const tokens = new Map<string, string | null>();
  let reported = 0;
  let refused = 0;
  let failed = 0;
  let consecutiveRateLimits = 0;

  for (const inv of invoices) {
    if (consecutiveRateLimits >= PAYMENT_REPORT_RATE_LIMIT_STOP) {
      // Limite de débit de la plateforme : les factures restantes gardent leur
      // rang (aucun essai compté) et seront présentées au prochain passage.
      console.error(`[reportCollectedInvoices] ${consecutiveRateLimits} réponses 429 consécutives : passage interrompu`);
      break;
    }
    try {
      if (!tokens.has(inv.societyId)) tokens.set(inv.societyId, await getSocietyAccessToken(inv.societyId));
      await withRetry(
        () => pa.updateFlowStatus(
          inv.einvoiceXmlUrl!,
          { status: "PAYEE", date: now.toISOString() },
          tokens.get(inv.societyId) ?? undefined,
        ),
        { retries: 1, baseDelayMs: 500, maxDelayMs: 2_000, maxTotalDelayMs: 2_000, shouldRetry: isTransientPaError },
      );
      await prisma.invoice.update({ where: { id: inv.id }, data: { einvoicePaymentReportedAt: now } });
      reported++;
      consecutiveRateLimits = 0;
    } catch (err) {
      if (!isTransientPaError(err)) {
        const e = err as PAClientError;
        await prisma.invoice.update({
          where: { id: inv.id },
          data: { einvoicePaymentReportError: `Refus de la plateforme (${e.status}) : ${e.body}`.slice(0, 1000) },
        });
        refused++;
        consecutiveRateLimits = 0;
        continue;
      }
      consecutiveRateLimits = err instanceof PAClientError && err.status === 429 ? consecutiveRateLimits + 1 : 0;
      failed++;
      const attempts = (inv.einvoicePaymentReportAttempts ?? 0) + 1;
      if (attempts >= PAYMENT_REPORT_MAX_ATTEMPTS) {
        console.error(`[reportCollectedInvoices] Facture ${inv.invoiceNumber ?? inv.id} : abandon après ${attempts} essais`, err);
        await prisma.invoice.update({
          where: { id: inv.id },
          data: {
            einvoicePaymentReportAttempts: attempts,
            einvoicePaymentReportNextAt: null,
            einvoicePaymentReportError: `Statut « Encaissée » non transmis après ${attempts} essais (dernière erreur ${errorText(err)})`.slice(0, 1000),
          },
        });
      } else {
        console.error(`[reportCollectedInvoices] Facture ${inv.invoiceNumber ?? inv.id} (essai ${attempts}) :`, err);
        await prisma.invoice.update({
          where: { id: inv.id },
          data: {
            einvoicePaymentReportAttempts: attempts,
            einvoicePaymentReportNextAt: nextPaymentReportAttemptAt(now, attempts),
          },
        });
      }
    }
  }
  return { reported, refused, failed };
}
