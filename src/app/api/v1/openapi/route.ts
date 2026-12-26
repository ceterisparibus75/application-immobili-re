import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { NextResponse } from "next/server";
import { getOptionalAuthenticatedRouteContext } from "@/lib/api-auth";
import { authenticatePublicApiRequest } from "@/lib/public-api/auth";
import { openApiSpec } from "@/lib/openapi";

/**
 * GET /api/v1/openapi — spécification OpenAPI 3.1. Accessible à un utilisateur
 * administrateur (page /api-docs) ou avec une clé API valide (outils d'intégration).
 */
export async function GET(req: Request) {
  const session = await getOptionalAuthenticatedRouteContext();
  if (session && !req.headers.has("authorization") && !req.headers.has("x-api-key")) {
    const access = await requireActiveSocietyRouteContext({ minRole: "ADMIN_SOCIETE", access: { module: "administration", permission: "read" } });
    if (access instanceof NextResponse) return access;
  } else {
    const context = await authenticatePublicApiRequest(req);
    if (context instanceof NextResponse) return context;
  }

  return NextResponse.json(openApiSpec, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
