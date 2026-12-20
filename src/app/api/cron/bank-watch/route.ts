import { verifyCronSecret } from "@/lib/cron-auth";
import { sendSecurityAlertEmail } from "@/lib/email";
import { GET as monitorHealth } from "@/app/api/security-health/route";
import { GET as check } from "@/app/api/bank-job-health/route";

export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization"))) return new Response(null, { status: 401 });
  const result = await check().catch(() => null);
  const security = await monitorHealth().catch(() => null);
  const monitoringDown = security?.status !== 204;
  if (result?.status === 204 && !monitoringDown) return Response.json({ healthy: true });
  const mail = await sendSecurityAlertEmail({
    to: "contact@mygestia.immo",
    title: monitoringDown ? "Surveillance de sécurité interrompue" : "Contrôle des changements bancaires en échec",
    introHtml: monitoringDown ? "Vérifiez la collecte de sécurité et le traitement bancaire dans les journaux de production." : "Le contrôle horaire signale un retard, une erreur de traitement ou une notification en attente.",
    warning: "Vérifiez la dernière exécution et les notifications avant tout règlement. Aucun IBAN ne doit être transmis par courriel.",
    ctaLabel: "Ouvrir MyGestia",
    manageUrl: "https://app.mygestia.immo/login",
  });
  return Response.json({ healthy: false, accepted: mail.success }, { status: mail.success ? 200 : 503 });
}
