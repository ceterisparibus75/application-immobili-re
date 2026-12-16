import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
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
 * Design : lecture pure, aucune mutation. Le cron appelle ce builder puis
 * envoie l'email ; le flag `dailyDigestLastSentAt` et l'instantané du suivi
 * de l'indexation (recordDigestIndexationSnapshots) sont posés ensuite.
 *
 * Révisions bloquées / anomalies d'indexation : seuls les baux dont le motif
 * est nouveau ou a changé depuis le dernier digest sont signalés ; le lundi,
 * tous les motifs persistants sont rappelés (voir digest-indexation-snapshot).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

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
  leasesEndingSoon: number; // Baux dont l'endDate est dans les 30 prochains jours
  documentsExpiringSoon: number; // Documents avec dateExpiration ≤ 30j
  emailDeliveryIssues: number; // Preuves d'envoi FAILED/BOUNCED récentes
}

export interface DailyDigest {
  userId: string;
  userEmail: string;
  userName: string | null;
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
      society: { isActive: true },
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
  const [drafts, overdue, revisions, leasesEnding, documentsExpiring, emailFailed, checkedLeases, previousSnapshot] = await Promise.all([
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
    prisma.lease.count({
      where: {
        societyId,
        status: "EN_COURS",
        deletedAt: null,
        endDate: { gte: now, lte: in30Days },
      },
    }),
    prisma.document.count({
      where: {
        societyId,
        deletedAt: null,
        expiresAt: { gte: now, lte: in30Days },
      },
    }),
    // Échecs des dernières 24 h : envoi refusé, rejet, `email.failed` ou
    // `email.suppressed` (A229) — y compris ceux signalés par Resend après coup
    // pour un envoi plus ancien (`lastEventAt` = dernier événement appliqué).
    prisma.emailDeliveryProof.count({
      where: {
        societyId,
        status: { in: ["FAILED", "BOUNCED"] },
        OR: [{ sentAt: { gte: yesterday } }, { lastEventAt: { gte: yesterday } }],
      },
    }),
    // Motifs mémorisés par le cron rent-revisions (I16) et le contrôle de
    // cohérence (M6, ligne « INTEGRITY: ») ; classés par buildIndexationCheckSnapshot.
    prisma.lease.findMany({
      where: { ...indexedLeases, lastRevisionCheckError: { not: null } },
      select: { id: true, lastRevisionCheckError: true },
    }),
    loadPreviousIndexationSnapshot(societyId, userId),
  ]);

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

export async function buildDailyDigestForUser(userId: string, now: Date = new Date()): Promise<DailyDigest | null> {
  const [user, memberships] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, firstName: true, lastName: true, name: true, isActive: true, dailyDigestEnabled: true },
    }),
    getManagedSocieties(userId),
  ]);

  if (!user || !user.isActive || !user.dailyDigestEnabled) return null;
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
export async function getEligibleUserIdsForDigest(): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: {
      isActive: true,
      dailyDigestEnabled: true,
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
