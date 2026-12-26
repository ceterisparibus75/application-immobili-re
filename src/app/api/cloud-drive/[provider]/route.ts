import { NextResponse, type NextRequest } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { exchange, supported, config } from "@/lib/cloud-drive/providers";
import { connect } from "@/lib/cloud-drive/sync";
import { decrypt } from "@/lib/encryption";
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  const { provider } = await params;
  if (!supported(provider)) return new Response(null, { status: 404 });
  const cfg = config(provider);
  if (!cfg || req.nextUrl.origin !== cfg.origin)
    return new Response(null, { status: 400 });
  const finish = (status: string) => {
    const response = NextResponse.redirect(
      cfg.origin + "/documents/drive?result=" + status,
      303,
    );
    response.cookies.delete("__Host-cloud-link");
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  };
  try {
    const ctx = await requireActiveSocietyRouteContext({
      access: { module: "documents", permission: "write" },
      minRole: "ADMIN_SOCIETE",
      alsoRead: ["facturation", "banque"],
    });
    if (ctx instanceof NextResponse) return ctx;
    const saved = JSON.parse(
      decrypt(req.cookies.get("__Host-cloud-link")?.value || ""),
    );
    const code = req.nextUrl.searchParams.get("code");
    if (
      !code ||
      saved.expires < Date.now() ||
      saved.provider !== provider ||
      saved.user !== ctx.userId ||
      saved.sid !== ctx.societyId ||
      saved.state !== req.nextUrl.searchParams.get("state")
    )
      return finish("failed");
    const { refresh } = await exchange(provider, {
      code,
      verifier: saved.verifier,
    });
    await connect(ctx.societyId, ctx.userId, provider, refresh);
    return finish("connected");
  } catch {
    return finish("failed");
  }
}
