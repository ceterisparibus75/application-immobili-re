import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { chargeRefusal } from "@/lib/charge-preflight";
import { mobilityWarning } from "@/lib/charge-statement-rules";
import { toParisDayKey } from "@/lib/paris-date";
import { generateChargeStatementPdfBuffer } from "@/lib/charge-statement-pdf";
import { buildStorageFileName } from "@/lib/storage-path";

type ChargeStatementDetails = {
  tenantName?: string;
  periodHolderLabel?: string;
  holders?: unknown[];
  occupancyStart?: string;
  occupancyEnd?: string;
  prorataDays?: number;
  categories?: Array<{
    categoryName: string;
    nature?: string;
    totalAmount?: number;
    recoverableAmount?: number;
    allocationMethod?: string;
    allocationRate?: number;
    tenantShare?: number;
  }>;
};

function tenantName(tenant: {
  entityType: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
}): string {
  if (tenant.entityType === "PERSONNE_MORALE") return tenant.companyName ?? "Locataire";
  return `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "Locataire";
}

function normalizeCategories(details: ChargeStatementDetails | null) {
  return (details?.categories ?? []).map((category) => ({
    categoryName: category.categoryName,
    nature: category.nature ?? "RECUPERABLE",
    totalAmount: category.totalAmount ?? 0,
    recoverableAmount: category.recoverableAmount ?? 0,
    allocationMethod: category.allocationMethod ?? "",
    allocationRate: category.allocationRate ?? 0,
    tenantShare: category.tenantShare ?? 0,
  }));
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const routeContext = await requireActiveSocietyRouteContext({ access: { module: "charges", permission: "read" }, minRole: "LECTURE" });
    if (routeContext instanceof NextResponse) return routeContext;

    const { id } = await params;
    const regularization = await prisma.chargeRegularization.findFirst({
      where: { id, societyId: routeContext.societyId },
      include: {
        society: {
          select: {
            name: true,
            addressLine1: true,
            postalCode: true,
            city: true,
            email: true,
          },
        },
        lease: {
          include: {
            tenant: {
              select: {
                entityType: true,
                firstName: true,
                lastName: true,
                companyName: true,
              },
            },
            lot: {
              include: {
                building: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });

    if (!regularization) {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Décompte de charges introuvable" } }, { status: 404 });
    }

    if (regularization.lease.leaseType === "MOBILITE") {
      return NextResponse.json({ error: { code: "CONFLICT", message: mobilityWarning } }, { status: 409 });
    }
    if (regularization.isFinalized) {
      const refusal = await chargeRefusal(prisma, routeContext.societyId, regularization, false);
      if (refusal) return NextResponse.json({ error: { code: "CONFLICT", message: refusal } }, { status: 409 });
    }
    const details = regularization.details as ChargeStatementDetails | null;
    // Titulaire(s) de la période régularisée (A89), enregistrés au calcul.
    const name = details?.holders && details.tenantName ? details.tenantName : tenantName(regularization.lease.tenant);
    const pdfBuffer = await generateChargeStatementPdfBuffer({
      leaseType: regularization.lease.leaseType,
      finalized: regularization.isFinalized,
      fiscalYear: regularization.fiscalYear,
      periodStart: toParisDayKey(regularization.periodStart),
      periodEnd: toParisDayKey(regularization.periodEnd),
      occupancyStart: details?.occupancyStart ?? toParisDayKey(new Date(Math.max(regularization.periodStart.getTime(), (regularization.lease.startDate ?? regularization.periodStart).getTime()))),
      occupancyEnd: details?.occupancyEnd ?? toParisDayKey(new Date(Math.min(regularization.periodEnd.getTime(), (regularization.lease.endDate ?? regularization.periodEnd).getTime()))),
      tenantName: name,
      periodHolderLabel: details?.periodHolderLabel ?? null,
      lotNumber: regularization.lease.lot.number,
      buildingName: regularization.lease.lot.building.name,
      totalCharges: regularization.totalCharges,
      totalProvisions: regularization.totalProvisions,
      balance: regularization.balance,
      categories: normalizeCategories(details),
      prorataDays: details?.prorataDays,
      society: regularization.society,
    });

    const filename = buildStorageFileName(
      ["decompte-charges", String(regularization.fiscalYear), name],
      "pdf",
      "decompte-charges"
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Content-Length": String(pdfBuffer.length),
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (error) {
    console.error("[charge-regularization-pdf]", error);
    return NextResponse.json(
      { error: { code: "PDF_ERROR", message: "Erreur lors de la génération du PDF" } },
      { status: 500 }
    );
  }
}
