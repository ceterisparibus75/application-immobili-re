import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { runTreasuryWatch } from "@/lib/treasury/monitor";

export const maxDuration = 300;

export async function GET(req: Request) {
  if (!env.CRON_SECRET) return Response.json({ error: "CRON_NOT_CONFIGURED" }, { status: 500 });
  if (!verifyCronSecret(req.headers.get("authorization")))
    return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const now = new Date();
    const stats = await runTreasuryWatch(now, now.getUTCHours() >= 14);
    return cronJsonResponse(stats, stats);
  } catch {
    return Response.json({ error: "Suivi de trésorerie indisponible" }, { status: 500 });
  }
}
