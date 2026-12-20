import { verifyCronSecret } from "@/lib/cron-auth";
import { sendSecurityAlertEmail } from "@/lib/email";
import { GET as check } from "@/app/api/bank-job-health/route";

export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization"))) return new Response(null, { status: 401 });
  const result = await check().catch(() => null);
  if (result?.status === 204) return Response.json({ healthy: true });
  const mail = await sendSecurityAlertEmail({
    to: "contact@mygestia.immo",
    title: "Contrôle des changements bancaires en échec",
    introHtml: "Le contrôle horaire signale un retard, une erreur de traitement ou une notification en attente.",
    warning: "Vérifiez la dernière exécution et les notifications avant tout règlement. Aucun IBAN ne doit être transmis par courriel.",
    ctaLabel: "Ouvrir MyGestia",
    manageUrl: "https://app.mygestia.immo/login",
  });
  return Response.json({ healthy: false, accepted: mail.success }, { status: mail.success ? 200 : 503 });
}
