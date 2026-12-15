import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert } from "@/lib/lease-renewal-alert";
import { applyDueTenantTransfers } from "@/lib/lease-tenant-transfer";
import { finalizeDueScheduledExits } from "@/lib/lease-exit-finalize";
import { retryPendingSignatureWork } from "@/lib/signature-archive";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET non configuré" }, { status: 500 });
  }
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  try {
    const now = new Date();

    // Sorties programmées (A77) : résiliation effective le jour de la sortie
    // (bail « Résilié », lots libérés), src/lib/lease-exit-finalize.ts.
    const scheduledExits = await finalizeDueScheduledExits(now);
    if (scheduledExits.errors.length > 0) {
      console.error("[cron/lease-alerts] sorties programmées", scheduledExits.errors);
    }

    // Transferts de bail arrivés à leur date d'effet (A88) : le cessionnaire
    // devient le titulaire courant du bail.
    const transfers = await applyDueTenantTransfers(now);

    // Baux en cours : l'échéance est calculée après reconduction
    // tacite (lease-term.ts) et l'alerte part un mois avant la date limite du
    // congé le plus long (lease-renewal-alert.ts).
    const runningLeases = await prisma.lease.findMany({
      where: {
        deletedAt: null,
        exitDate: null,
        status: { not: "RESILIE" },
      },
      select: {
        id: true,
        societyId: true,
        leaseType: true,
        status: true,
        startDate: true,
        endDate: true,
        durationMonths: true,
        exitDate: true,
        tenant: {
          select: {
            entityType: true,
            companyName: true,
            firstName: true,
            lastName: true,
          },
        },
        lot: {
          select: {
            number: true,
            building: { select: { name: true } },
          },
        },
      },
    });

    let notificationsCreated = 0;
    let expiringLeases = 0;

    for (const lease of runningLeases) {
      const alert = getLeaseRenewalAlert(lease, now);
      if (!alert) continue;
      expiringLeases++;

      // Une notification par bail, par échéance et par étape (alerte, puis rappel
      // 15 jours avant la date limite du congé du bailleur) : toute notification
      // créée depuis le début de l'étape suffit (pas de doublon d'un jour sur
      // l'autre ; nouvelle alerte après reconduction).
      const existing = await prisma.notification.findFirst({
        where: {
          societyId: lease.societyId,
          type: "BAIL_EXPIRING",
          link: `/baux/${lease.id}`,
          createdAt: { gte: alert.dedupeFrom },
        },
        select: { id: true },
      });
      if (existing) continue;

      const tenantName =
        lease.tenant.entityType === "PERSONNE_MORALE"
          ? (lease.tenant.companyName ?? "")
          : `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim();
      const { title, message } = formatLeaseRenewalAlert(
        alert,
        { tenantName, lotLabel: `lot ${lease.lot.number}, ${lease.lot.building.name}` },
        now,
      );

      const societyUsers = await prisma.userSociety.findMany({
        where: { societyId: lease.societyId },
        select: { userId: true },
      });
      for (const { userId } of societyUsers) {
        await prisma.notification.create({
          data: {
            userId,
            societyId: lease.societyId,
            type: "BAIL_EXPIRING",
            title,
            message,
            link: `/baux/${lease.id}`,
          },
        });
      }
      notificationsCreated++;
    }

    // Diagnostics expirant dans les 30 prochains jours
    const in30Days = new Date(now);
    in30Days.setDate(in30Days.getDate() + 30);

    const expiringDiagnostics = await prisma.diagnostic.findMany({
      where: {
        expiresAt: { gte: now, lte: in30Days },
      },
      include: {
        building: {
          select: { id: true, name: true, societyId: true },
        },
      },
    });

    for (const diag of expiringDiagnostics) {
      if (!diag.expiresAt) continue;

      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const existing = await prisma.notification.findFirst({
        where: {
          societyId: diag.building.societyId,
          type: "DIAGNOSTIC_EXPIRING",
          link: `/patrimoine/immeubles/${diag.building.id}`,
          createdAt: { gte: startOfMonth },
        },
      });
      if (existing) continue;

      const daysLeft = Math.ceil(
        (diag.expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
      );

      // Récupérer les utilisateurs de la société
      const societyUsers = await prisma.userSociety.findMany({
        where: { societyId: diag.building.societyId },
        select: { userId: true },
      });

      for (const { userId } of societyUsers) {
        await prisma.notification.create({
          data: {
            userId,
            societyId: diag.building.societyId,
            type: "DIAGNOSTIC_EXPIRING",
            title: `Diagnostic ${diag.type} expire dans ${daysLeft} jours`,
            message: `Le diagnostic ${diag.type} de l'immeuble ${diag.building.name} expire le ${diag.expiresAt.toLocaleDateString("fr-FR")}.`,
            link: `/patrimoine/immeubles/${diag.building.id}`,
          },
        });
      }
      notificationsCreated++;
    }

    // Signatures DocuSign : PDF signés non archivés et envois non rattachés.
    // Un échec ici ne compromet pas les alertes déjà créées.
    let signatures: Awaited<ReturnType<typeof retryPendingSignatureWork>> | { error: string };
    try {
      signatures = await retryPendingSignatureWork(now);
    } catch (error) {
      console.error("[cron/lease-alerts] reprise des signatures", error);
      signatures = { error: "Reprise des signatures en échec" };
    }

    return NextResponse.json({
      success: true,
      scheduledExitsFinalized: scheduledExits.finalized,
      expiringLeases,
      expiringDiagnostics: expiringDiagnostics.length,
      notificationsCreated,
      tenantTransfersApplied: transfers.applied,
      signatures,
    });
  } catch (error) {
    console.error("[cron/lease-alerts]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
