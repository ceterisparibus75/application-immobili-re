import { monitorHealth } from "@/lib/security-health";
import { probeAuthorized } from "@/lib/probe-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!probeAuthorized(req)) return new Response(null, { status: 401, headers: { "Cache-Control": "no-store" } });
  return monitorHealth();
}
