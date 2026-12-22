import { verifyCronSecret } from "@/lib/cron-auth";
import { monitor } from "@/lib/document-monitor";

export const maxDuration = 60;
export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization"))) return new Response(null, { status: 401 });
  try {
    return new Response(null, { status: await monitor(new Date()) ? 204 : 503 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
