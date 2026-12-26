import { trustedIp } from "@/lib/trusted-ip";
import { NextRequest, NextResponse } from "next/server";
import { getApiRatelimit } from "@/lib/rate-limit";

export async function enforceWebhookRateLimit(
  request: NextRequest,
  provider: string
): Promise<NextResponse | null> {
  const ip = trustedIp(request.headers);
  if (!ip && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Adresse réseau indisponible" }, { status: 503 });
  }
  const limiter = getApiRatelimit();
  const result = await limiter.limit(`webhook:${provider}:${ip ?? "local"}`);

  if (result.success) {
    return null;
  }

  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
  return NextResponse.json(
    { error: "Trop de requêtes" },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfter) },
    }
  );
}
