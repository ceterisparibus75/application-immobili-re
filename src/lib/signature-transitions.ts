import type { Prisma, PrismaClient, SignatureStatus } from "@/generated/prisma/client";

/**
 * Transitions des demandes de signature DocuSign (audit Codex A126).
 *
 * Les notifications DocuSign Connect peuvent arriver en retard, en double ou
 * dans le désordre : une ancienne notification « delivered » ne doit jamais
 * faire repasser une enveloppe signée à « ouverte ». Règles :
 * - rang : CREATING = FAILED (0) < SENT (1) < DELIVERED (2) < COMPLETED = DECLINED = VOIDED (3) ;
 * - COMPLETED, DECLINED et VOIDED sont terminaux : plus aucune transition ;
 * - une transition n'est appliquée que vers un rang strictement supérieur ;
 * - une notification plus ancienne que la dernière appliquée (`statusEventAt`) est ignorée ;
 * - un statut DocuSign inconnu ne change rien (l'appelant le journalise) ;
 * - l'écriture est conditionnelle (`updateMany` filtré sur le statut courant
 *   et l'horodatage) : deux notifications simultanées ne peuvent pas se doubler.
 */

export const SIGNATURE_STATUS_RANK: Record<SignatureStatus, number> = {
  CREATING: 0,
  FAILED: 0,
  SENT: 1,
  DELIVERED: 2,
  COMPLETED: 3,
  DECLINED: 3,
  VOIDED: 3,
};

export const TERMINAL_SIGNATURE_STATUSES: readonly SignatureStatus[] = ["COMPLETED", "DECLINED", "VOIDED"];

/** Statuts d'une demande en cours (une nouvelle demande pour le même document est refusée). */
export const PENDING_SIGNATURE_STATUSES: readonly SignatureStatus[] = ["CREATING", "SENT", "DELIVERED"];

/** Au-delà de ce nombre d'échecs de lecture consécutifs, la vérification automatique d'une demande s'arrête (A558). */
export const SIGNATURE_STATUS_CHECK_MAX_FAILURES = 6;

/**
 * Remise à zéro du suivi des échecs de lecture (A558) : après toute lecture
 * réussie chez DocuSign et à chaque transition appliquée (webhook compris,
 * relecture R13) — une demande devenue DELIVERED ou COMPLETED ne reste pas
 * exclue de la relecture quotidienne par un ancien compteur. Efface aussi le
 * début de panne générale (`statusUnavailableSince`).
 */
export const SIGNATURE_STATUS_CHECK_RESET = {
  statusCheckFailures: 0,
  statusCheckNextAt: null,
  // DocuSign a répondu : la panne générale éventuelle est terminée (décision du 17/12/2026).
  statusUnavailableSince: null,
} as const;

/** Nom du champ personnalisé DocuSign qui porte l'identifiant de la demande locale. */
export const SIGNATURE_CORRELATION_FIELD = "mygestiaSignatureRequestId";

const DOCUSIGN_STATUS_MAP: Record<string, SignatureStatus> = {
  sent: "SENT",
  delivered: "DELIVERED",
  completed: "COMPLETED",
  declined: "DECLINED",
  voided: "VOIDED",
};

/** Statut DocuSign → statut interne ; null si inconnu (« created », « signed », etc.). */
export function mapDocuSignStatus(status: string | null | undefined): SignatureStatus | null {
  if (!status) return null;
  return DOCUSIGN_STATUS_MAP[status.trim().toLowerCase()] ?? null;
}

export function isTerminalSignatureStatus(status: SignatureStatus): boolean {
  return TERMINAL_SIGNATURE_STATUSES.includes(status);
}

/** Statuts depuis lesquels `next` peut être atteint. */
export function signatureStatusPredecessors(next: SignatureStatus): SignatureStatus[] {
  const rank = SIGNATURE_STATUS_RANK[next];
  return (Object.keys(SIGNATURE_STATUS_RANK) as SignatureStatus[]).filter(
    (status) => !isTerminalSignatureStatus(status) && SIGNATURE_STATUS_RANK[status] < rank
  );
}

export function canTransitionSignatureStatus(current: SignatureStatus, next: SignatureStatus): boolean {
  return signatureStatusPredecessors(next).includes(current);
}

/** Date ISO valide ou null. */
export function parseEventDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export type SignatureStatusUpdate = {
  next: SignatureStatus;
  /** Horodatage de la notification (null si DocuSign ne le fournit pas). */
  eventAt?: Date | null;
  completedAt?: Date | null;
  declinedAt?: Date | null;
  declineReason?: string | null;
  voidedAt?: Date | null;
  voidReason?: string | null;
};

type SignatureDb = Pick<PrismaClient, "signatureRequest"> | Prisma.TransactionClient;

/**
 * Applique un changement de statut s'il respecte l'ordre des statuts et
 * l'horodatage. Retourne true si la ligne a été modifiée.
 */
export async function applySignatureStatusUpdate(
  db: SignatureDb,
  signatureRequestId: string,
  update: SignatureStatusUpdate
): Promise<boolean> {
  const { next, eventAt } = update;
  const predecessors = signatureStatusPredecessors(next);
  if (predecessors.length === 0) return false;

  const data: Prisma.SignatureRequestUpdateManyMutationInput = { status: next, ...SIGNATURE_STATUS_CHECK_RESET };
  if (eventAt) data.statusEventAt = eventAt;
  if (next === "COMPLETED") data.signedAt = update.completedAt ?? eventAt ?? new Date();
  if (next === "DECLINED") {
    data.declinedAt = update.declinedAt ?? eventAt ?? new Date();
    data.declineReason = update.declineReason ?? null;
  }
  if (next === "VOIDED") {
    data.voidedAt = update.voidedAt ?? eventAt ?? new Date();
    data.voidReason = update.voidReason ?? null;
  }
  if (next !== "FAILED") data.sendError = null;

  const where: Prisma.SignatureRequestWhereInput = {
    id: signatureRequestId,
    status: { in: predecessors },
  };
  if (eventAt) {
    where.OR = [{ statusEventAt: null }, { statusEventAt: { lte: eventAt } }];
  }

  const result = await db.signatureRequest.updateMany({ where, data });
  return result.count === 1;
}

/**
 * Statuts d'une demande dont l'enveloppe n'est pas (ou pas encore) rattachée :
 * réservation (`CREATING`) ou échec d'envoi (`FAILED`).
 */
export const UNATTACHED_SIGNATURE_STATUSES: SignatureStatus[] = ["CREATING", "FAILED"];

/**
 * Rattache une enveloppe à sa demande (audit A557) : identifiant d'enveloppe,
 * statut `SENT` et effacement du motif d'échec en UNE écriture conditionnelle
 * (demande encore sans enveloppe, en réservation ou en échec). Une coupure ne
 * peut plus laisser une demande « échec » dotée d'une enveloppe, que la reprise
 * ignorait et qui laissait passer un second envoi du même bail. Partagé par
 * l'envoi, le webhook, la vérification et la reprise quotidienne. Retourne
 * true si la ligne a été modifiée.
 */
export async function attachEnvelopeAsSent(
  db: SignatureDb,
  signatureRequestId: string,
  envelopeId: string
): Promise<boolean> {
  const result = await db.signatureRequest.updateMany({
    where: { id: signatureRequestId, envelopeId: null, status: { in: UNATTACHED_SIGNATURE_STATUSES } },
    data: { envelopeId, status: "SENT", sendError: null, ...SIGNATURE_STATUS_CHECK_RESET },
  });
  return result.count === 1;
}

/**
 * Demande « envoi incertain » (audit A557, décision du 16/12/2026) : statut
 * `CREATING` ou `FAILED` alors qu'une enveloppe lui est rattachée (rattachement
 * en deux temps de l'ancien code, interrompu). Elle n'est plus remise `SENT` à
 * l'aveugle : l'enveloppe est lue chez DocuSign (renvoi, reprise quotidienne,
 * bouton « Vérifier auprès de DocuSign ») et son vrai statut appliqué. Tant
 * que la lecture échoue, la demande bloque tout renvoi.
 */
export const ATTACHED_UNSENT_WHERE: Prisma.SignatureRequestWhereInput = {
  status: { in: UNATTACHED_SIGNATURE_STATUSES },
  envelopeId: { not: null },
};

/**
 * Relecture R13 : le bail ou le document a-t-il un envoi en signature non
 * confirmé — demande `CREATING` (réponse de DocuSign attendue) ou envoi
 * incertain (`FAILED` doté d'une enveloppe) ? Sa mise en corbeille est alors
 * refusée : l'enveloppe existe peut-être et le PDF signé n'aurait plus de
 * destination. À appeler sous le verrou de ligne du bail ou du document
 * (FOR NO KEY UPDATE, même verrou que la réservation) : une réservation
 * simultanée voit la corbeille, ou la corbeille voit la réservation.
 */
export async function hasUnconfirmedSignatureSend(
  db: SignatureDb,
  target: { leaseId: string } | { documentId: string }
): Promise<boolean> {
  const count = await db.signatureRequest.count({
    where: { ...target, OR: [{ status: "CREATING" }, ATTACHED_UNSENT_WHERE] },
  });
  return count > 0;
}

/** Message de refus de la mise en corbeille (relecture R13). */
export const TRASH_BLOCKED_BY_SIGNATURE_MESSAGE =
  "Un envoi en signature électronique est en attente de confirmation par DocuSign : la mise en corbeille est refusée. Utilisez « Vérifier auprès de DocuSign » sur le bail, ou réessayez dans un quart d'heure.";
