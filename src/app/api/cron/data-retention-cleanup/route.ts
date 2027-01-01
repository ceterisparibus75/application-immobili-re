import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cronJsonResponse } from "@/lib/cron-result";
import { verifyCronSecret } from "@/lib/cron-auth";
import { UNMATCHED_EVENTS_PROVIDER } from "@/lib/email-delivery-proof";
import { anonymizeTenant, NOT_ANONYMIZED_TENANT_FILTER } from "@/lib/rgpd-anonymize";
import { retryPendingStorageDeletions, type StorageDeletionRetryResult } from "@/lib/rgpd-storage-deletion";
import {
  isOccupationRetentionExpired,
  TENANT_RETENTION_BATCH_SIZE,
  tenantRetentionCutoff,
  tenantRetentionWhere,
} from "@/lib/tenant-retention";

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Durée de conservation des fiches d'attente d'événements Resend jamais rapprochées. */
const UNMATCHED_RESEND_RETENTION_DAYS = 30;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  try {
    const results = await runDataRetentionCleanup();
    const failed = results.anonymizationFailed
      + ("error" in results.storageDeletions ? 1 : results.storageDeletions.stillPending)
      + Number(typeof results.unmatchedResendHoldersDeleted !== "number");
    // Les quatre purges initiales ont abouti si nous arrivons ici.
    return cronJsonResponse(results, { succeeded: 4 + results.anonymized, failed });
  } catch (error) {
    console.error("[cron/data-retention-cleanup]", error);
    return NextResponse.json({ error: "Erreur lors de la purge RGPD" }, { status: 500 });
  }
}

async function runDataRetentionCleanup() {
  const now = new Date();
  await prisma.verificationToken.deleteMany({
    where: { expires: { lt: now }, OR: [{ token: { startsWith: "portal:" } }, { token: { startsWith: "delivery:" } }, { token: { startsWith: "powens:" } }] },
  });
  const oneYearAgo = new Date(now.getTime() - 1 * YEAR_MS);
  const threeYearsAgo = new Date(now.getTime() - 3 * YEAR_MS);

  // 1. AuditLog > 1 an — suppression définitive (RGPD : durée 1 an)
  const { count: auditDeleted } = await prisma.auditLog.deleteMany({
    where: { createdAt: { lt: oneYearAgo } },
  });

  // 2. GdprRequest complétées > 3 ans — suppression définitive
  const { count: gdprDeleted } = await prisma.gdprRequest.deleteMany({
    where: {
      status: { in: ["completed", "refused"] },
      processedAt: { lt: threeYearsAgo },
    },
  });

  // 3. Consentements révoqués > 3 ans — suppression définitive (RGPD : 3 ans après révocation)
  const { count: consentDeleted } = await prisma.consent.deleteMany({
    where: {
      isGranted: false,
      revokedAt: { lt: threeYearsAgo },
    },
  });

  // 4. Notifications lues > 6 mois — suppression pour éviter accumulation
  const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
  const { count: notificationsDeleted } = await prisma.notification.deleteMany({
    where: {
      type: { not: "WORK_ITEM_ASSIGNED" },
      isRead: true,
      createdAt: { lt: sixMonthsAgo },
    },
  });

  // 5. Anonymisation des locataires archivés 5 ans après leur DERNIÈRE sortie
  //    effective (tous baux confondus), sans impayé, procédure ni activité
  //    récente — règles dans src/lib/tenant-retention.ts. La date de fin
  //    contractuelle ne compte pas (locataire resté dans les lieux).
  const retentionCutoff = tenantRetentionCutoff(now);
  const tenantsToAnonymize = await prisma.tenant.findMany({
    where: {
      ...tenantRetentionWhere(retentionCutoff),
      // Exclure ceux déjà anonymisés (préfixe actuel et ancien préfixe de la route)
      ...NOT_ANONYMIZED_TENANT_FILTER,
    },
    select: {
      id: true,
      societyId: true,
      deletedAt: true,
      leases: { select: { status: true, exitDate: true } },
    },
    // Tri déterministe ; la limite porte sur des locataires déjà filtrés.
    orderBy: [{ retentionAttemptAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    take: TENANT_RETENTION_BATCH_SIZE, // traiter par batch pour éviter les timeouts
  });

  // Double contrôle : au moins un bail, et dernière sortie effective établie
  // et antérieure de plus de 5 ans (sinon on n'anonymise pas).
  const eligibleTenants = tenantsToAnonymize.filter((t) =>
    isOccupationRetentionExpired(t.leases, retentionCutoff)
  );

  let anonymized = 0;
  let anonymizationSkipped = 0;
  let anonymizationFailed = 0;
  for (const tenant of eligibleTenants) {
    try {
      // État relu sous verrou : une fiche restaurée entre la sélection et
      // l'écriture est laissée intacte (relecture adverse du 16/12/2026).
      const result = await anonymizeTenant(tenant.societyId, tenant.id, [], {
        onlyIfStillArchived: { deletedAt: tenant.deletedAt ?? null },
      });
      if (result?.skipped) anonymizationSkipped++;
      else if (result && !result.alreadyAnonymized) anonymized++;
    } catch (error) {
      anonymizationFailed++;
      await prisma.tenant.updateMany({
        where: { id: tenant.id, societyId: tenant.societyId, isActive: false, ...NOT_ANONYMIZED_TENANT_FILTER },
        data: { retentionAttemptAt: now },
      });
      console.error("[cron/data-retention-cleanup] anonymisation échouée", tenant.id, error);
    }
  }

  // 6. Fichiers restant à supprimer après une anonymisation (Storage en échec,
  //    A252) : nouvel essai, puis clôture des demandes « files_pending » terminées.
  //    Après l'étape 5 pour reprendre aussi ses échecs.
  let storageDeletions: StorageDeletionRetryResult | { error: string };
  try {
    storageDeletions = await retryPendingStorageDeletions();
  } catch (error) {
    console.error("[cron/data-retention-cleanup] reprise des suppressions de fichiers échouée", error);
    storageDeletions = { error: "Reprise des suppressions de fichiers échouée" };
  }

  // 7. Fiches d'attente d'événements Resend (`resend_unmatched`, contre-audit
  //    A230) jamais rapprochées de leur preuve après 30 jours : sans société,
  //    elles échappent à l'anonymisation RGPD (filtrée sur la société) alors
  //    qu'elles contiennent destinataire, objet et charge utile (revue adverse
  //    du 16/12/2026). Événements supprimés d'abord, puis les fiches.
  let unmatchedResendHoldersDeleted: number | { error: string };
  try {
    const cutoff = new Date(now.getTime() - UNMATCHED_RESEND_RETENTION_DAYS * DAY_MS);
    const holderWhere = { provider: UNMATCHED_EVENTS_PROVIDER, createdAt: { lt: cutoff } };
    await prisma.emailDeliveryEvent.deleteMany({ where: { proof: holderWhere } });
    ({ count: unmatchedResendHoldersDeleted } = await prisma.emailDeliveryProof.deleteMany({ where: holderWhere }));
  } catch (error) {
    console.error("[cron/data-retention-cleanup] purge des événements Resend en attente échouée", error);
    unmatchedResendHoldersDeleted = { error: "Purge des événements Resend en attente échouée" };
  }

  return {
    auditDeleted,
    gdprDeleted,
    consentDeleted,
    notificationsDeleted,
    anonymized,
    anonymizationSkipped,
    anonymizationFailed,
    storageDeletions,
    unmatchedResendHoldersDeleted,
  };
}
