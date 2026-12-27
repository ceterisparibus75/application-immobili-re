import { verifyCronSecret } from "@/lib/cron-auth";
import { syncPostalProofs } from "@/lib/postal/archive";
export const maxDuration = 300;
export async function GET(request: Request) {
  if (!verifyCronSecret(request.headers.get("authorization")))
    return Response.json({ error: "Non autorisé" }, { status: 401 });
  const report = await syncPostalProofs();
  return Response.json(report, {
    status: report.failed ? (report.processed ? 207 : 500) : 200,
  });
}
