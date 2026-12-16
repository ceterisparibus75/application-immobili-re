/**
 * Résiliation effective d'un bail à la date de sortie du locataire (A77,
 * 17/12/2026).
 *
 * Une sortie datée d'aujourd'hui ou d'un jour passé résilie le bail tout de
 * suite (`recordLeaseExit`). Une sortie datée dans le futur est une sortie
 * PROGRAMMÉE : le bail reste « En cours » avec sa date de sortie (`exitDate`),
 * le lot reste occupé et la génération continue, la dernière période étant
 * proratisée jusqu'à la sortie par le moteur habituel. La tâche quotidienne
 * des baux (`/api/cron/lease-alerts`) applique la résiliation le jour de la
 * sortie (`finalizeDueScheduledExits`).
 *
 * Seuls les baux dont la sortie a été enregistrée par la fenêtre « Sortie du
 * locataire » (événement « Sortie du locataire ») sont résiliés par la tâche :
 * une date de sortie saisie à la main sur la fiche du bail ne déclenche rien.
 */

import { prisma } from "@/lib/prisma";
import { EXIT_EVENT_TITLE } from "@/lib/lease-exit";
import { toParisDayKey } from "@/lib/paris-date";
import { legalEventResolutionFields } from "@/lib/legal-event-status";
import type { Prisma } from "@/generated/prisma/client";
import { emitLeasesTerminated } from "@/lib/webhooks/business-events";

function fmt(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

/** Date de sortie (minuit UTC du jour saisi) comparable au jour Paris courant. */
export function exitDayKey(exitDate: Date): string {
  return exitDate.toISOString().slice(0, 10);
}

/** Une sortie est programmée si son jour est postérieur à aujourd'hui (Europe/Paris). */
export function isScheduledExit(exitDate: Date, now: Date = new Date()): boolean {
  return exitDayKey(exitDate) > toParisDayKey(now);
}

/**
 * Passe le bail en « Résilié » et libère ses lots. Retourne `false` si le
 * bail était déjà résilié (aucune écriture).
 */
export async function applyLeaseTermination(
  tx: Prisma.TransactionClient,
  params: { societyId: string; leaseId: string; exitDate: Date; lotIds: string[] },
): Promise<boolean> {
  const { societyId, leaseId, exitDate, lotIds } = params;
  const updated = await tx.lease.updateMany({
    where: { id: leaseId, societyId, status: { not: "RESILIE" } },
    data: { status: "RESILIE", exitDate },
  });
  if (updated.count !== 1) return false;

  if (lotIds.length > 0) {
    await tx.lot.updateMany({
      where: { id: { in: lotIds }, building: { societyId } },
      data: { status: "VACANT", currentRent: null },
    });
  }
  await tx.leaseTenantHistory.updateMany({
    where: { societyId, leaseId, endDate: null },
    data: { endDate: exitDate },
  });
  await tx.legalEvent.updateMany({
    where: { societyId, leaseId, type: "CONGE", status: { in: ["OUVERT", "EN_COURS"] } },
    data: { status: "RESOLU", ...legalEventResolutionFields("RESOLU", { note: `Sortie effective le ${fmt(exitDate)}` }) },
  });
  return true;
}

/** Résilie les baux dont la sortie programmée est atteinte (tâche quotidienne). */
export async function finalizeDueScheduledExits(
  now: Date = new Date(),
): Promise<{ finalized: number; errors: string[] }> {
  const todayEnd = new Date(`${toParisDayKey(now)}T00:00:00.000Z`);
  const due = await prisma.lease.findMany({
    where: {
      deletedAt: null,
      status: { not: "RESILIE" },
      exitDate: { not: null, lte: todayEnd },
      legalEvents: { some: { type: "AUTRE", title: EXIT_EVENT_TITLE } },
    },
    select: { id: true, societyId: true, exitDate: true, leaseLots: { select: { lotId: true } } },
  });

  let finalized = 0;
  const errors: string[] = [];
  for (const lease of due) {
    if (!lease.exitDate) continue;
    const exitDate = lease.exitDate;
    try {
      const done = await prisma.$transaction((tx) =>
        applyLeaseTermination(tx, {
          societyId: lease.societyId,
          leaseId: lease.id,
          exitDate,
          lotIds: lease.leaseLots.map((ll) => ll.lotId),
        }),
      );
      if (done) {
        finalized++;
        // Webhook (API publique) : après la transaction réussie (démonstration exclue par l'émission).
        await emitLeasesTerminated(lease.societyId, [lease.id]);
      }
    } catch (error) {
      errors.push(`Bail ${lease.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { finalized, errors };
}
