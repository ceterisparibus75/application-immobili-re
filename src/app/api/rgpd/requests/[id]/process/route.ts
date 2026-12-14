import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createAuditLog } from "@/lib/audit";
import { exportTenantData } from "@/lib/rgpd-export";
import { anonymizeTenant, eraseTenantRelatedPerson, maskEmail } from "@/lib/rgpd-anonymize";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const context = await requireActiveSocietyRouteContext({ minRole: "ADMIN_SOCIETE" });
  if (context instanceof NextResponse) return context;

  const { id } = await params;
  const body = await request.json();
  const action = body.action as string; // "approve" | "refuse"

  const gdprRequest = await prisma.gdprRequest.findFirst({
    where: { id, societyId: context.societyId, status: "pending" },
  });

  if (!gdprRequest) {
    return NextResponse.json({ error: "Demande introuvable" }, { status: 404 });
  }

  if (action === "refuse") {
    await prisma.gdprRequest.update({
      where: { id },
      data: {
        status: "refused",
        processedAt: new Date(),
        processedBy: context.userId,
      },
    });
    return NextResponse.json({ message: "Demande refusée" });
  }

  // Traiter la demande selon le type
  try {
    switch (gdprRequest.requestType) {
      case "deletion":
        await processDataDeletion(context.societyId, gdprRequest.requesterEmail);
        break;
      case "access":
      case "portability": {
        // Export automatique des donnees du locataire
        const exportData = await exportTenantData(
          context.societyId,
          gdprRequest.requesterEmail
        );

        await createAuditLog({
          societyId: context.societyId,
          userId: context.userId,
          action: "EXPORT",
          entity: "GdprRequest",
          entityId: id,
          details: {
            type: gdprRequest.requestType,
            email: gdprRequest.requesterEmail,
            tenantCount: exportData.tenants.length,
          },
        });
        break;
      }
      case "rectification":
        // La rectification est manuelle — marquer comme traitee
        break;
      case "opposition":
        // Opposition au traitement — desactiver le locataire
        await processOpposition(context.societyId, gdprRequest.requesterEmail);
        break;
    }

    await prisma.gdprRequest.update({
      where: { id },
      data: {
        status: "completed",
        processedAt: new Date(),
        processedBy: context.userId,
      },
    });

    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "GdprRequest",
      entityId: id,
      // Après un effacement, le journal ne reprend pas l'adresse en clair.
      details: {
        type: gdprRequest.requestType,
        email: gdprRequest.requestType === "deletion" ? maskEmail(gdprRequest.requesterEmail) : gdprRequest.requesterEmail,
      },
    });

    return NextResponse.json({ message: "Demande traitée avec succès" });
  } catch (err) {
    console.error("[rgpd-process]", err);
    return NextResponse.json({ error: "Erreur lors du traitement" }, { status: 500 });
  }
}

async function processDataDeletion(societyId: string, email: string) {
  const normalizedEmail = email.trim();
  // Recherche insensible à la casse : « Jean.Dupont@x.fr » = « jean.dupont@x.fr ».
  const tenants = await prisma.tenant.findMany({
    where: { societyId, email: { equals: normalizedEmail, mode: "insensitive" } },
    select: { id: true, firstName: true, lastName: true, companyName: true },
  });

  for (const tenant of tenants) {
    // Un bail en cours impose de conserver les données (exécution du contrat).
    const activeLeases = await prisma.lease.count({
      where: { tenantId: tenant.id, status: "EN_COURS", deletedAt: null },
    });
    if (activeLeases > 0) {
      const name = [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || tenant.companyName || "Le locataire";
      throw new Error(`${name} a un bail en cours — effacement impossible`);
    }
  }

  for (const tenant of tenants) {
    await anonymizeTenant(societyId, tenant.id, [normalizedEmail]);
  }

  // La personne peut aussi être mandataire ou contact d'un autre locataire.
  await eraseTenantRelatedPerson(societyId, normalizedEmail);
}

async function processOpposition(societyId: string, email: string) {
  // Archiver les locataires qui s'opposent au traitement
  await prisma.tenant.updateMany({
    where: { societyId, email: { equals: email.trim(), mode: "insensitive" } },
    data: { isActive: false },
  });
}
