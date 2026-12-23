import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "locataires", permission: "read" } });
    if (context instanceof NextResponse) return context;

    const tenants = await prisma.tenant.findMany({
      where: { societyId: context.societyId, isActive: true },
      select: {
        id: true,
        entityType: true,
        companyName: true,
        firstName: true,
        lastName: true,
        email: true,
      },
      orderBy: [{ companyName: "asc" }, { lastName: "asc" }],
    });

    return NextResponse.json({ data: tenants });
  } catch {
    return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "Erreur serveur" } }, { status: 500 });
  }
}
