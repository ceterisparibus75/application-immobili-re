import { watchDrives } from "@/lib/cloud-drive/watch";
import { verifyCronSecret } from "@/lib/cron-auth";
import { monitor } from "@/lib/document-monitor";

export const maxDuration = 60;
export async function GET(req: Request) {
  if (!verifyCronSecret(req.headers.get("authorization")))
    return new Response(null, { status: 401 });
  try {
    const checks = await Promise.allSettled([
      monitor(new Date()),
      watchDrives(new Date()),
    ]);
    return new Response(null, {
      status: checks.every((x) => x.status === "fulfilled" && x.value)
        ? 204
        : 503,
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
