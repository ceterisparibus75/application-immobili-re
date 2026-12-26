import { serviceStatus } from "@/lib/dataroom-health";
import { probeAuthorized } from "@/lib/probe-auth";

export const dynamic = "force-dynamic";
const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  if (!probeAuthorized(req)) return reply(401);
  try {
    return reply((await serviceStatus()).every((s) => s.state === "ok") ? 204 : 503);
  } catch {
    return reply(503);
  }
}
