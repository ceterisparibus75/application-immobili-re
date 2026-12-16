import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendInsuranceReminderEmail, sendInsuranceExpiryEmail, sendInsuranceExpiryMissingEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { deliverEmail } from "@/lib/email-delivery";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: { code: "CRON_NOT_CONFIGURED", message: "CRON_SECRET non configure" } }, { status: 500 });
  }
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non autorise" } }, { status: 401 });
  }

  try {
    const portalUrl = env.AUTH_URL ?? "https://app.mygestia.immo";
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
    const sixtyDaysFromNow = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
    let sent = 0;
    let failed = 0;

    // --- Cas 1 : assurance manquante (comportement existant) ---
    const tenantsMissing = await prisma.tenant.findMany({
      where: {
        society: NOT_DEMO_SOCIETY,
        isActive: true,
        insuranceUploadedAt: null,
        portalAccess: { isActive: true, invitedAt: { lt: thirtyDaysAgo } },
        OR: [
          { insuranceReminderSentAt: null },
          { insuranceReminderSentAt: { lt: thirtyDaysAgo } },
        ],
      },
      include: { society: { select: { name: true } } },
    });

    for (const tenant of tenantsMissing) {
      const tenantName =
        tenant.entityType === "PERSONNE_MORALE"
          ? (tenant.companyName ?? "")
          : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

      // A68 (17/12/2026) : date de dernière relance et compteur seulement après un envoi réussi,
      // sinon le locataire est retenté au prochain passage (pas d'attente de 30 jours).
      const outcome = await deliverEmail(
        "cron/insurance-reminder.missing",
        () =>
          sendInsuranceReminderEmail({
            to: tenant.email,
            tenantName,
            societyName: tenant.society.name,
            portalUrl,
          }),
        { tenantId: tenant.id }
      );
      if (!outcome.ok) {
        failed++;
        continue;
      }

      await prisma.tenant.update({
        where: { id: tenant.id },
        data: { insuranceReminderSentAt: now },
      });

      sent++;
    }

    // --- Cas 2 : assurance expirante ou expirée ---
    const tenantsExpiring = await prisma.tenant.findMany({
      where: {
        society: NOT_DEMO_SOCIETY,
        isActive: true,
        insuranceUploadedAt: { not: null },
        insuranceExpiresAt: { not: null, lte: sixtyDaysFromNow },
        portalAccess: { isActive: true },
        OR: [
          { insuranceReminderSentAt: null },
          { insuranceReminderSentAt: { lt: fourteenDaysAgo } },
        ],
      },
      include: { society: { select: { name: true } } },
    });

    for (const tenant of tenantsExpiring) {
      if (!tenant.insuranceExpiresAt) continue;

      const daysLeft = Math.ceil(
        (tenant.insuranceExpiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)
      );

      const tenantName =
        tenant.entityType === "PERSONNE_MORALE"
          ? (tenant.companyName ?? "")
          : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

      const expiresAt = tenant.insuranceExpiresAt;
      const outcome = await deliverEmail(
        "cron/insurance-reminder.expiry",
        () =>
          sendInsuranceExpiryEmail({
            to: tenant.email,
            tenantName,
            societyName: tenant.society.name,
            expiresAt,
            portalUrl,
            daysLeft,
          }),
        { tenantId: tenant.id }
      );
      if (!outcome.ok) {
        failed++;
        continue;
      }

      await prisma.tenant.update({
        where: { id: tenant.id },
        data: { insuranceReminderSentAt: now },
      });

      sent++;
    }

    // --- Cas 3 : attestation déposée sans date d'échéance (17/12/2026) ---
    // Dépôts antérieurs à l'échéance obligatoire : invitation à redéposer avec la
    // date, au plus une relance tous les 30 jours (insuranceReminderSentAt, remis à
    // zéro au dépôt et à la saisie de l'échéance par le gestionnaire).
    const tenantsWithoutExpiry = await prisma.tenant.findMany({
      where: {
        society: NOT_DEMO_SOCIETY,
        isActive: true,
        insuranceUploadedAt: { not: null },
        insuranceExpiresAt: null,
        portalAccess: { isActive: true },
        OR: [
          { insuranceReminderSentAt: null },
          { insuranceReminderSentAt: { lt: thirtyDaysAgo } },
        ],
      },
      include: { society: { select: { name: true } } },
    });

    for (const tenant of tenantsWithoutExpiry) {
      const tenantName =
        tenant.entityType === "PERSONNE_MORALE"
          ? (tenant.companyName ?? "")
          : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

      const outcome = await deliverEmail(
        "cron/insurance-reminder.expiry-missing",
        () =>
          sendInsuranceExpiryMissingEmail({
            to: tenant.email,
            tenantName,
            societyName: tenant.society.name,
            portalUrl,
          }),
        { tenantId: tenant.id }
      );
      if (!outcome.ok) {
        failed++;
        continue;
      }

      await prisma.tenant.update({
        where: { id: tenant.id },
        data: { insuranceReminderSentAt: now },
      });

      sent++;
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse({ sent, failed }, { succeeded: sent, failed });
  } catch (error) {
    console.error("[cron/insurance-reminder]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
