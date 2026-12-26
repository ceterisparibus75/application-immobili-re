import { verifyCronSecret } from "@/lib/cron-auth";
import { runCloud, operate } from "@/lib/cloud-drive/sync";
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

// Targeted, paused-only inventory. Never run other companies' queues.
export async function POST(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization")))
    return new Response(null, { status: 401 });
  const sid = req.headers.get("x-society-id");
  if (!sid || !/^c[a-z0-9]{20,35}$/.test(sid))
    return new Response(null, { status: 400 });
  try {
    return new Response(null, {
      status: (await operate(sid, null, "inspect")) ? 204 : 503,
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
