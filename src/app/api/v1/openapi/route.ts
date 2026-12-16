import { NextResponse } from "next/server";
import { getOptionalAuthenticatedRouteContext } from "@/lib/api-auth";
import { authenticatePublicApiRequest } from "@/lib/public-api/auth";
import { openApiSpec } from "@/lib/openapi";

/**
 * GET /api/v1/openapi — spécification OpenAPI 3.1. Accessible à un utilisateur
 * connecté (page /api-docs) ou avec une clé API valide (outils d'intégration).
 */
export async function GET(req: Request) {
  const session = await getOptionalAuthenticatedRouteContext();
  if (!session) {
    const context = await authenticatePublicApiRequest(req);
    if (context instanceof NextResponse) return context;
  }

  return NextResponse.json(openApiSpec, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
