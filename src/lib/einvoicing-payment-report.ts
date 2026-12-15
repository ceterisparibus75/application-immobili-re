import { invoicePaidAmount } from "@/lib/invoice-outstanding";
import { prisma } from "@/lib/prisma";
import { getPAClient, PAClientError } from "@/lib/pa-client";
import { getSocietyAccessToken } from "@/lib/pa-oauth";

/** Types de facture qui ne donnent jamais lieu à un statut « Encaissée ». */
const NON_ENCAISSABLES = ["AVOIR", "QUITTANCE", "DEPOT_DE_GARANTIE"] as const;

/** Nombre maximal de statuts envoyés par passage de la tâche horaire. */
export const PAYMENT_REPORT_BATCH = 200;

/**
 * Envoie le statut « Encaissée » (fr:212) pour chaque facture émise transmise à
 * la plateforme agréée et entièrement payée. Sans détail, SUPER PDP retient le
 * total de la facture comme montant encaissé (référence OpenAPI, invoice_events) :
 * on n'envoie donc le statut qu'une fois la facture soldée, jamais sur un
 * paiement partiel. Un refus de la plateforme (4xx) est conservé sur la facture
 * et arrête les nouveaux essais ; une erreur 5xx ou réseau sera retentée.
 */
export async function reportCollectedInvoices(now: Date = new Date()): Promise<{
  reported: number;
  refused: number;
  failed: number;
}> {
  const pa = getPAClient();
  if (!pa) return { reported: 0, refused: 0, failed: 0 };

  // Le statut PAYE peut provenir d'un avoir. Le 212 sans détail représente
  // le TTC entier. Parcourir les pages pour ne pas bloquer les factures suivantes.
  const page = (cursor?: string) => prisma.invoice.findMany({
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    where: {
      status: "PAYE",
      totalTTC: { gt: 0 },
      payments: { some: { amount: { gt: 0 } } },
      einvoiceXmlUrl: { not: null },
      NOT: [{ einvoiceXmlUrl: { startsWith: "invoices/" } }],
      invoiceType: { notIn: [...NON_ENCAISSABLES] },
      einvoicePaymentReportedAt: null,
      einvoicePaymentReportError: null,
    },
    select: { id: true, societyId: true, einvoiceXmlUrl: true, invoiceNumber: true,
      totalTTC: true, payments: { select: { amount: true } } },
    orderBy: [{ issueDate: "asc" }, { id: "asc" }],
    take: PAYMENT_REPORT_BATCH,
  });

  const invoices: Awaited<ReturnType<typeof page>> = [];
  let cursor: string | undefined;
  while (invoices.length < PAYMENT_REPORT_BATCH) {
    const rows = await page(cursor);
    for (const row of rows) {
      if (row.totalTTC > 0 && invoicePaidAmount(row) >= row.totalTTC) invoices.push(row);
      if (invoices.length === PAYMENT_REPORT_BATCH) break;
    }
    if (rows.length < PAYMENT_REPORT_BATCH) break;
    cursor = rows[rows.length - 1].id;
  }

  const tokens = new Map<string, string | null>();
  let reported = 0;
  let refused = 0;
  let failed = 0;

  for (const inv of invoices) {
    try {
      if (!tokens.has(inv.societyId)) tokens.set(inv.societyId, await getSocietyAccessToken(inv.societyId));
      await pa.updateFlowStatus(
        inv.einvoiceXmlUrl!,
        { status: "PAYEE", date: now.toISOString() },
        tokens.get(inv.societyId) ?? undefined,
      );
      await prisma.invoice.update({ where: { id: inv.id }, data: { einvoicePaymentReportedAt: now } });
      reported++;
    } catch (err) {
      if (err instanceof PAClientError && err.status >= 400 && err.status < 500) {
        await prisma.invoice.update({
          where: { id: inv.id },
          data: { einvoicePaymentReportError: `Refus de la plateforme (${err.status}) : ${err.body}`.slice(0, 1000) },
        });
        refused++;
      } else {
        console.error(`[reportCollectedInvoices] Facture ${inv.invoiceNumber ?? inv.id}:`, err);
        failed++;
      }
    }
  }
  return { reported, refused, failed };
}
