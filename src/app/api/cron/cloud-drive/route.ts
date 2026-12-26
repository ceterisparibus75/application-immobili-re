import { verifyCronSecret } from "@/lib/cron-auth";
import { runCloud } from "@/lib/cloud-drive/sync";
export const maxDuration = 60;
export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization")))
    return new Response(null, { status: 401 });
  try {
    return new Response(null, { status: (await runCloud()) ? 204 : 503 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
