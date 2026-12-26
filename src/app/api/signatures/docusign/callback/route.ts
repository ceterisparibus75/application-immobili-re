import { NextResponse, type NextRequest } from "next/server";
import { getFullSession } from "@/lib/auth-session";
import { env } from "@/lib/env";
import { requireSocietyAccess } from "@/lib/permissions";
import { completeLink, linkCookie, linkPolicy } from "@/lib/signature-link";

export async function GET(req: NextRequest) {
  const redirect = (ok = false) =>
    NextResponse.redirect(new URL("/signatures?notice=" + (ok ? "linked" : "failure"), env.AUTH_URL), {
      status: 303,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  const session = await getFullSession();
  const societyId = req.cookies.get("active-society-id")?.value;
  const cookie = req.cookies.get(linkCookie)?.value;
  const query = req.nextUrl.searchParams;
  if (!session?.user?.id || !societyId || !cookie || query.has("error")) return redirect();
  try {
    await requireSocietyAccess(session.user.id, societyId, linkPolicy);
    const ok = await completeLink(
      { societyId, userId: session.user.id },
      cookie,
      query.get("state") ?? "",
      query.get("code") ?? "",
    );
    const response = redirect(ok);
    if (ok) response.cookies.set(linkCookie, "", { maxAge: 0, path: "/api/signatures/docusign/callback" });
    return response;
  } catch {
    return redirect();
  }
}
