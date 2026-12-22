import { annualReminders } from "@/lib/charge-reminders";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert, leaseRenewalAlertDedupe } from "@/lib/lease-renewal-alert";
import { naturalPersonLessorOf } from "@/lib/lease-term";
import { applyDueTenantTransfers } from "@/lib/lease-tenant-transfer";
import { finalizeDueScheduledExits } from "@/lib/lease-exit-finalize";
import { retryPendingSignatureWork } from "@/lib/signature-archive";
import { notifyRecipientsOnce } from "@/lib/notifications-internal";

/** Fenêtre d'alerte des diagnostics (jours avant l'expiration). */
const DIAGNOSTIC_ALERT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  // Début de la route : point de départ du budget de temps de la reprise des
  // signatures (relecture R21), qui passe après les autres tâches.
  const routeStartedAt = Date.now();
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
        society: NOT_DEMO_SOCIETY,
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
        isFurnished: true,
        // Durée de reconduction d'un bail vide : 3 ou 6 ans selon le bailleur (art. 10).
        society: { select: { naturalPersonLessor: true } },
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
      const alert = getLeaseRenewalAlert({ ...lease, naturalPersonLessor: naturalPersonLessorOf(lease) }, now);
      if (!alert) continue;
      expiringLeases++;

      // Une notification par bail, par échéance annoncée, par étape (alerte, puis rappel
      // 15 jours avant la date limite du congé du bailleur) ET par destinataire
      // (A174) : un destinataire qui l'a reçue depuis le début de l'étape n'en
      // reçoit pas d'autre ; un passage interrompu est complété au suivant.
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
      const created = await notifyRecipientsOnce({
        userIds: societyUsers.map((u) => u.userId),
        societyId: lease.societyId,
        type: "BAIL_EXPIRING",
        title,
        message,
        // Case « Logement meublé » manquante : le lien affiché mène à la case (décision du
        // 16/12/2026) ; la clé de déduplication reste la fiche du bail (relecture R14) et
        // seule compte une alerte qui annonce la même échéance (décision du 17/12/2026,
        // relecture R15) : cocher la case sans changer le terme ne renvoie rien, un terme
        // corrigé part en nouvelle alerte.
        ...leaseRenewalAlertDedupe(alert, lease.id),
      });
      if (created > 0) notificationsCreated++;
    }

    // Diagnostics expirant dans les 30 prochains jours
    const in30Days = new Date(now);
    in30Days.setDate(in30Days.getDate() + DIAGNOSTIC_ALERT_DAYS);

    const expiringDiagnostics = await prisma.diagnostic.findMany({
      where: {
        expiresAt: { gte: now, lte: in30Days },
        building: { society: NOT_DEMO_SOCIETY },
      },
      include: {
        building: {
          select: { id: true, name: true, societyId: true },
        },
      },
    });

    for (const diag of expiringDiagnostics) {
      if (!diag.expiresAt) continue;

      const daysLeft = Math.ceil(
        (diag.expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
      );

      // Récupérer les utilisateurs de la société
      const societyUsers = await prisma.userSociety.findMany({
        where: { societyId: diag.building.societyId },
        select: { userId: true },
      });

      // A173 : clé = le diagnostic (et non l'immeuble et le mois, qui masquait le
      // second diagnostic d'un même immeuble) ; une alerte par destinataire et par
      // échéance (fenêtre ouverte 30 jours avant l'expiration, plus un jour de marge).
      const created = await notifyRecipientsOnce({
        userIds: societyUsers.map((u) => u.userId),
        societyId: diag.building.societyId,
        type: "DIAGNOSTIC_EXPIRING",
        title: `Diagnostic ${diag.type} expire dans ${daysLeft} jours`,
        message: `Le diagnostic ${diag.type} de l'immeuble ${diag.building.name} expire le ${diag.expiresAt.toLocaleDateString("fr-FR")}.`,
        link: `/patrimoine/immeubles/${diag.building.id}?diagnostic=${diag.id}`,
        since: new Date(diag.expiresAt.getTime() - (DIAGNOSTIC_ALERT_DAYS + 1) * DAY_MS),
      });
      if (created > 0) notificationsCreated++;
    }

    let annualFailure=0;
    try { notificationsCreated+=await annualReminders(now); }
    catch { annualFailure=1; console.error("[lease-alerts] Échec des rappels de régularisation"); }

    // Signatures DocuSign : PDF signés non archivés et envois non rattachés.
    // Un échec ici ne compromet pas les alertes déjà créées.
    let signatures: Awaited<ReturnType<typeof retryPendingSignatureWork>> | { error: string };
    try {
      signatures = await retryPendingSignatureWork(now, undefined, { startedAt: routeStartedAt });
    } catch (error) {
      console.error("[cron/lease-alerts] reprise des signatures", error);
      signatures = { error: "Reprise des signatures en échec" };
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    // Le passage des alertes lui-même a abouti (sinon exception → 500) : les
    // sorties programmées ou la reprise des signatures en échec le rendent partiel.
    return cronJsonResponse({
      scheduledExitsFinalized: scheduledExits.finalized,
      expiringLeases,
      expiringDiagnostics: expiringDiagnostics.length,
      notificationsCreated,
      tenantTransfersApplied: transfers.applied,
      signatures,
    }, {
      succeeded: 1 + scheduledExits.finalized,
      failed: annualFailure + scheduledExits.errors.length + ("error" in signatures ? 1 : 0),
    });
  } catch (error) {
    console.error("[cron/lease-alerts]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
