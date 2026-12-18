import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { DELIVERY_FAILURE_STATUSES } from "@/lib/email-delivery-proof-filters";
import { getLeaseTermStatus, naturalPersonLessorOf } from "@/lib/lease-term";
import { parisDaysBetween } from "@/lib/paris-date";
import { digestNotSentTodayWhere } from "@/lib/daily-digest-reservation";
import type { Prisma } from "@/generated/prisma/client";
import {
  DIGEST_SNAPSHOT_ENTITY,
  DIGEST_SNAPSHOT_EVENT,
  buildIndexationCheckSnapshot,
  diffIndexationChecks,
  isWeeklyReminderDay,
  parseIndexationSnapshot,
  snapshotsEqual,
  type IndexationCheckDigest,
  type IndexationCheckSnapshot,
} from "@/lib/digest-indexation-snapshot";

/**
 * Construit le digest quotidien d'un utilisateur : agrège les items
 * "à traiter" ce jour sur toutes ses sociétés (ADMIN_SOCIETE + GESTIONNAIRE).
 *
 * Design : lecture pure, aucune mutation. Le cron appelle ce builder, réserve
 * l'envoi du jour (`reserveDailyDigest`, A192) puis envoie l'email ;
 * l'instantané du suivi de l'indexation (recordDigestIndexationSnapshots) est
 * posé après un envoi réussi, la réservation rendue après un échec.
 *
 * Révisions bloquées / anomalies d'indexation : seuls les baux dont le motif
 * est nouveau ou a changé depuis le dernier digest sont signalés ; le lundi,
 * tous les motifs persistants sont rappelés (voir digest-indexation-snapshot).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Horizon des « baux qui arrivent à échéance » du récapitulatif, en jours civils de Paris. */
export const DIGEST_LEASE_END_DAYS = 30;

type LeaseTermRow = {
  leaseType: string;
  status: string;
  startDate: Date;
  endDate: Date | null;
  durationMonths: number | null;
  exitDate: Date | null;
  /** Bailleur personne physique ou défini à l'article 13 (durée de reconduction, art. 10). */
  naturalPersonLessor: boolean;
  /** Colocation, sous-location : logement meublé ; null = inconnu. */
  isFurnished: boolean | null;
};

/**
 * A190 (16/12/2026) : un bail arrive à échéance d'après le terme de la période EN COURS
 * (`lease-term.ts`, après reconduction tacite — même règle que les alertes d'échéance), et non
 * d'après la date de fin initiale. Terme compris entre aujourd'hui et J+30 (jours civils de Paris).
 */
export function countLeasesEndingSoon(leases: LeaseTermRow[], now: Date, days = DIGEST_LEASE_END_DAYS): number {
  return leases.filter((lease) => {
    const term = getLeaseTermStatus(lease, now);
    if (!term.isRunning || !term.currentTermEnd) return false;
    // Sortie programmée avant le terme : le bail finit par la sortie, pas d'échéance à traiter (R13).
    if (term.scheduledExit && term.scheduledExit.getTime() < term.currentTermEnd.getTime()) return false;
    const remaining = parisDaysBetween(now, term.currentTermEnd);
    return remaining >= 0 && remaining <= days;
  }).length;
}

/**
 * A191 (16/12/2026) : échecs de livraison sélectionnés sur la date de l'ÉCHEC — `bouncedAt` pour
 * un rejet (à défaut le dernier événement), le dernier événement ou la date d'envoi pour un échec
 * immédiat (`FAILED`, posé à l'envoi) — et non sur la date d'envoi : un rejet revenu le 16 pour un
 * envoi du 14 est signalé. Statuts = ceux du lien du courriel (`DELIVERY_FAILURE_STATUSES`).
 */
export function emailDeliveryIssuesWhere(societyId: string, since: Date): Prisma.EmailDeliveryProofWhereInput {
  const [bounced, failed] = DELIVERY_FAILURE_STATUSES;
  return {
    societyId,
    OR: [
      { status: bounced, bouncedAt: { gte: since } },
      { status: bounced, bouncedAt: null, lastEventAt: { gte: since } },
      { status: failed, OR: [{ lastEventAt: { gte: since } }, { sentAt: { gte: since } }] },
    ],
  };
}

export interface DigestSocietyBlock {
  societyId: string;
  societyName: string;
  drafts: number; // Brouillons de facture à valider
  overdueInvoices: {
    count: number;
    totalRemaining: number;
  };
  pendingRevisions: number; // Révisions de loyer en attente de validation
  /**
   * Suivi de l'indexation (dernier contrôle du cron rent-revisions) :
   * blocked / integrityIssues = baux à signaler (nouveaux ou modifiés depuis
   * le dernier digest, ou tous le jour du rappel hebdomadaire).
   */
  revisionChecks: IndexationCheckDigest;
  /** Instantané à mémoriser après le digest (empreintes par bail) */
  indexationSnapshot: IndexationCheckSnapshot;
  /** L'instantané diffère du dernier mémorisé */
  indexationSnapshotChanged: boolean;
  leasesEndingSoon: number; // Baux dont le terme en cours (après reconduction) tombe dans les 30 prochains jours
  documentsExpiringSoon: number; // Documents avec dateExpiration ≤ 30j
  emailDeliveryIssues: number; // Échecs de livraison (BOUNCED/FAILED) survenus dans les dernières 24 h
}

export interface DailyDigest {
  userId: string;
  userEmail: string;
  userName: string | null;
  /** Date du dernier récapitulatif envoyé (remise en place si l'envoi du jour échoue, A192). */
  previousSentAt: Date | null;
  /** Résumé hebdomadaire : semaine du dernier envoi (remise en place si l'envoi échoue). */
  previousWeek?: string | null;
  societies: DigestSocietyBlock[];
  // Compteurs globaux pré-calculés pour éviter la duplication côté template
  totals: {
    drafts: number;
    overdueInvoices: number;
    overdueRemaining: number;
    pendingRevisions: number;
    revisionChecksBlocked: number;
    revisionIntegrityIssues: number;
    leasesEndingSoon: number;
    documentsExpiringSoon: number;
    emailDeliveryIssues: number;
    grandTotal: number; // Somme des catégories à traiter
  };
}

/**
 * Récupère les sociétés sur lesquelles un utilisateur peut agir (rôles
 * gestionnaires uniquement, filtre sociétés actives).
 */
async function getManagedSocieties(userId: string) {
  return prisma.userSociety.findMany({
    where: {
      userId,
      role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] },
      society: { isActive: true, isDemo: false }, // pas de résumé pour la société de démonstration (A264)
    },
    select: {
      society: { select: { id: true, name: true } },
    },
  });
}

/** Dernier instantané du suivi de l'indexation mémorisé pour cet utilisateur et cette société. */
async function loadPreviousIndexationSnapshot(societyId: string, userId: string): Promise<IndexationCheckSnapshot | null> {
  const last = await prisma.auditLog.findFirst({
    where: { societyId, entity: DIGEST_SNAPSHOT_ENTITY, entityId: userId },
    orderBy: { createdAt: "desc" },
    select: { details: true },
  });
  return last ? parseIndexationSnapshot(last.details) : null;
}

async function buildSocietyBlock(
  societyId: string,
  societyName: string,
  now: Date,
  userId: string,
): Promise<DigestSocietyBlock> {
  const in30Days = new Date(now.getTime() + 30 * DAY_MS);
  const yesterday = new Date(now.getTime() - 1 * DAY_MS);

  const indexedLeases = { societyId, status: "EN_COURS" as const, deletedAt: null, indexType: { not: null } };
  const [drafts, overdue, revisions, documentsExpiring, emailFailed, checkedLeases, previousSnapshot, runningLeases] = await Promise.all([
    prisma.invoice.count({
      where: { societyId, status: "BROUILLON" },
    }),
    // Impayés échus : règle unique (src/lib/invoice-unpaid.ts).
    prisma.invoice.findMany({
      where: unpaidInvoiceWhere({ societyId, overdueAt: now }),
      select: { ...INVOICE_REMAINING_DUE_SELECT, invoiceType: true, status: true },
    }),
    prisma.rentRevision.count({
      where: {
        status: "PROPOSEE",
        lease: { societyId, status: "EN_COURS" },
      },
    }),
    prisma.document.count({
      where: {
        societyId,
        deletedAt: null,
        expiresAt: { gte: now, lte: in30Days },
      },
    }),
    // Échecs des dernières 24 h (A191, A229) : rejet, `email.failed` ou `email.suppressed`,
    // y compris signalés par Resend après coup pour un envoi plus ancien.
    prisma.emailDeliveryProof.count({ where: emailDeliveryIssuesWhere(societyId, yesterday) }),
    // Motifs mémorisés par le cron rent-revisions (I16) et le contrôle de
    // cohérence (M6, ligne « INTEGRITY: ») ; classés par buildIndexationCheckSnapshot.
    prisma.lease.findMany({
      where: { ...indexedLeases, lastRevisionCheckError: { not: null } },
      select: { id: true, lastRevisionCheckError: true },
    }),
    loadPreviousIndexationSnapshot(societyId, userId),
    // Baux en cours : le terme de la période en cours est recalculé (reconduction tacite, A190).
    prisma.lease.findMany({
      where: { societyId, status: "EN_COURS", deletedAt: null },
      select: {
        leaseType: true, status: true, startDate: true, endDate: true, durationMonths: true, exitDate: true,
        isFurnished: true,
        society: { select: { naturalPersonLessor: true } },
      },
    }),
  ]);
  const leasesEnding = countLeasesEndingSoon(
    runningLeases.map((lease) => ({ ...lease, naturalPersonLessor: naturalPersonLessorOf(lease) })),
    now,
  );

  const indexationSnapshot = buildIndexationCheckSnapshot(checkedLeases);
  const reference = previousSnapshot ?? { blocked: {}, integrity: {} };

  const overdueDue = overdue.map((inv) => invoiceRemainingDue(inv)).filter((due) => due > UNPAID_EPSILON);
  const overdueCount = overdueDue.length;
  const overdueRemaining = overdueDue.reduce((sum, due) => sum + due, 0);

  return {
    societyId,
    societyName,
    drafts,
    overdueInvoices: {
      count: overdueCount,
      totalRemaining: Math.round(overdueRemaining * 100) / 100,
    },
    pendingRevisions: revisions,
    revisionChecks: diffIndexationChecks(indexationSnapshot, reference, isWeeklyReminderDay(now)),
    indexationSnapshot,
    indexationSnapshotChanged: !previousSnapshot || !snapshotsEqual(indexationSnapshot, previousSnapshot),
    leasesEndingSoon: leasesEnding,
    documentsExpiringSoon: documentsExpiring,
    emailDeliveryIssues: emailFailed,
  };
}

export async function buildDailyDigestForUser(
  userId: string,
  now: Date = new Date(),
  // Résumé hebdomadaire (décision du 16/12/2026) : même contenu, éligibilité sur
  // `weeklyDigestEnabled`, dernier envoi = `weeklyDigestLastSentAt`.
  options: { frequency?: "daily" | "weekly" } = {},
): Promise<DailyDigest | null> {
  const weekly = options.frequency === "weekly";
  const [user, memberships] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        name: true,
        isActive: true,
        dailyDigestEnabled: true,
        dailyDigestLastSentAt: true,
        weeklyDigestEnabled: true,
        weeklyDigestWeek: true,
        weeklyDigestLastSentAt: true,
      },
    }),
    getManagedSocieties(userId),
  ]);

  if (!user || !user.isActive) return null;
  if (weekly ? !user.weeklyDigestEnabled : !user.dailyDigestEnabled) return null;
  if (memberships.length === 0) return null;

  const blocks = await Promise.all(
    memberships.map((m) => buildSocietyBlock(m.society.id, m.society.name, now, user.id))
  );

  const totals = blocks.reduce(
    (acc, b) => ({
      drafts: acc.drafts + b.drafts,
      overdueInvoices: acc.overdueInvoices + b.overdueInvoices.count,
      overdueRemaining: acc.overdueRemaining + b.overdueInvoices.totalRemaining,
      pendingRevisions: acc.pendingRevisions + b.pendingRevisions,
      revisionChecksBlocked: acc.revisionChecksBlocked + b.revisionChecks.blocked,
      revisionIntegrityIssues: acc.revisionIntegrityIssues + b.revisionChecks.integrityIssues,
      leasesEndingSoon: acc.leasesEndingSoon + b.leasesEndingSoon,
      documentsExpiringSoon: acc.documentsExpiringSoon + b.documentsExpiringSoon,
      emailDeliveryIssues: acc.emailDeliveryIssues + b.emailDeliveryIssues,
      grandTotal: 0,
    }),
    {
      drafts: 0,
      overdueInvoices: 0,
      overdueRemaining: 0,
      pendingRevisions: 0,
      revisionChecksBlocked: 0,
      revisionIntegrityIssues: 0,
      leasesEndingSoon: 0,
      documentsExpiringSoon: 0,
      emailDeliveryIssues: 0,
      grandTotal: 0,
    }
  );
  totals.grandTotal =
    totals.drafts +
    totals.overdueInvoices +
    totals.pendingRevisions +
    totals.revisionChecksBlocked +
    totals.revisionIntegrityIssues +
    totals.leasesEndingSoon +
    totals.documentsExpiringSoon +
    totals.emailDeliveryIssues;
  // Arrondi net
  totals.overdueRemaining = Math.round(totals.overdueRemaining * 100) / 100;

  const displayName = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.name || null;

  return {
    userId: user.id,
    userEmail: user.email,
    userName: displayName,
    previousSentAt: (weekly ? user.weeklyDigestLastSentAt : user.dailyDigestLastSentAt) ?? null,
    previousWeek: weekly ? (user.weeklyDigestWeek ?? null) : null,
    societies: blocks,
    totals,
  };
}

/**
 * Mémorise, dans le journal d'audit, les motifs d'indexation couverts par le
 * digest (une entrée par société, seulement si l'instantané a changé). À
 * appeler après un envoi réussi, ou quand le digest est silencieux (aucun
 * motif nouveau n'est alors présent : seuls des motifs résolus disparaissent).
 */
export async function recordDigestIndexationSnapshots(digest: DailyDigest): Promise<void> {
  for (const block of digest.societies) {
    if (!block.indexationSnapshotChanged) continue;
    const empty =
      Object.keys(block.indexationSnapshot.blocked).length === 0 &&
      Object.keys(block.indexationSnapshot.integrity).length === 0;
    await createAuditLog({
      societyId: block.societyId,
      userId: digest.userId,
      action: "UPDATE",
      entity: DIGEST_SNAPSHOT_ENTITY,
      entityId: digest.userId,
      details: {
        event: DIGEST_SNAPSHOT_EVENT,
        blocked: block.indexationSnapshot.blocked,
        integrity: block.indexationSnapshot.integrity,
        ...(empty ? { cleared: true } : {}),
      },
    });
  }
}

/** Identifie tous les utilisateurs éligibles pour le digest quotidien. */
export async function getEligibleUserIdsForDigest(now: Date = new Date()): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: {
      isActive: true,
      dailyDigestEnabled: true,
      // A192 : déjà servi aujourd'hui (jour civil de Paris) → hors sélection.
      ...digestNotSentTodayWhere(now),
      userSocieties: {
        some: {
          role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] },
          society: { isActive: true },
        },
      },
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}
