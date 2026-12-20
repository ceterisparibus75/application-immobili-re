import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, { status: "ok" | "error"; latencyMs?: number; error?: string }> = {};

  // Database check
  const dbStart = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = { status: "ok", latencyMs: Date.now() - dbStart };
  } catch (err) {
    // Le message brut de Prisma (hôte, base, utilisateur) reste dans les journaux du
    // serveur ; la réponse ne porte qu'un libellé (revue de sécurité du 20/12/2026).
    console.error("[health] base de données injoignable", err);
    checks.database = {
      status: "error",
      latencyMs: Date.now() - dbStart,
      error: "Base de données injoignable",
    };
  }

  const allHealthy = Object.values(checks).every((c) => c.status === "ok");

  return NextResponse.json(
    {
      status: allHealthy ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      version: process.env.npm_package_version ?? "0.1.0",
      checks,
    },
    { status: allHealthy ? 200 : 503 }
  );
}
