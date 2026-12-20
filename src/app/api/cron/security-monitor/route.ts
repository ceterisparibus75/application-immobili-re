import { verifyCronSecret } from "@/lib/cron-auth";
import { sendSecurityAlertEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { detectSignals, reasons, type Signal } from "@/lib/security-monitor";

export const maxDuration = 60;
const id = "security-monitor";
const minute = 60000;

export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization"))) return new Response(null, { status: 401 });
  const failure = () => new Response(null, { status: 503 });
  try {
    // Réserver un seul traitement à la fois, y compris si deux déclenchements se chevauchent.
    const now = new Date();
    const lease = "security-lease";
    const claimed = await prisma.$executeRaw`
      INSERT INTO "BankJobStatus" ("id","checkedAt","healthy") VALUES (${lease},${now},true)
      ON CONFLICT ("id") DO UPDATE SET "checkedAt" = excluded."checkedAt"
      WHERE "BankJobStatus"."checkedAt" < ${new Date(+now - 90000)}`;
    if (!claimed) return new Response(null, { status: 204 });
    const previous = await prisma.bankJobStatus.upsert({
      where: { id }, update: {}, create: { id, checkedAt: new Date(+now - 10 * minute), healthy: false },
    });
    const since = previous.checkedAt;
    const end = new Date(+now - 15000);
    // Fenêtre de contexte pour les corrélations, sans transférer les détails du journal.
    const from = new Date(Math.max(+since, +now - 24 * 60 * minute) - 31 * minute);
    const rows = await prisma.$queryRaw<Signal[]>`
      SELECT "createdAt" AS at, "societyId" AS org, "userId" AS actor, action::text, entity,
        details->>'event' AS event, details->>'role' AS role,
        COALESCE(details->>'targetUserId', "entityId") AS target,
        COALESCE(details->>'event' IN ('STRIPE_PENDING','STRIPE_CANCELLED','STRIPE_APPLIED') OR details->>'bankDetails' = 'CHANGE_PENDING_48H' OR details->>'event' = 'BANK_DETAILS_CHANGE_REQUESTED'
          OR (entity = 'SupplierInvoice' AND (details->'updatedFields') ? 'pendingBankRequestId'), false) AS bank
      FROM "AuditLog" WHERE "createdAt" > ${from} AND "createdAt" <= ${end}
        AND (action IN ('LOGIN','EXPORT') OR entity IN ('User','UserSociety','TenantMandataire','ApiKey','Webhook','Society','Proprietaire','SupplierInvoice','ReportSchedule'))
      ORDER BY "createdAt" DESC, id DESC LIMIT 10001`;
    const alerts = detectSignals(rows.reverse(), since);
    if (+now - +since > 15 * minute) alerts.add("gap");
    if (rows.length > 10000) alerts.add("overflow");
    if (alerts.size) {
      const result = await sendSecurityAlertEmail({
        to: "contact@mygestia.immo",
        title: "MyGestia – événements de sécurité à vérifier",
        introHtml: "<p>Examinez le journal entre " + since.toISOString() + " et " + end.toISOString() +
          " (UTC).</p><ul>" + [...alerts].map(a => "<li>" + reasons[a] + "</li>").join("") + "</ul>",
        warning: "Ces signaux demandent une vérification humaine. Aucun compte n’a été bloqué automatiquement.",
        ctaLabel: "Ouvrir MyGestia", manageUrl: "https://app.mygestia.immo/login",
      });
      if (!result.success) throw new Error("Notification non acceptée");
    }
    const status = { checkedAt: end, healthy: rows.length <= 10000 };
    await prisma.bankJobStatus.upsert({ where: { id }, create: { id, ...status }, update: status });
    return new Response(null, { status: status.healthy ? 204 : 503 });
  } catch {
    // Ne jamais avancer le curseur en cas d’échec de la messagerie.
    await prisma.bankJobStatus.updateMany({ where: { id }, data: { healthy: false } }).catch(() => undefined);
    return failure();
  }
}
