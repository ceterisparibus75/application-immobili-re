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

  const data: Prisma.SignatureRequestUpdateManyMutationInput = { status: next };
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
    data: { envelopeId, status: "SENT", sendError: null },
  });
  return result.count === 1;
}

/**
 * Remet au statut `SENT` les demandes `CREATING` ou `FAILED` déjà dotées d'une
 * enveloppe (audit A557) : lignes écrites en deux temps par l'ancien code de
 * rattachement et interrompues entre les deux. Une enveloppe rattachée a été
 * créée chez DocuSign (création toujours au statut « sent ») : la demande est
 * en cours et doit bloquer un renvoi ; la relecture chez DocuSign
 * (vérification, reprise quotidienne) la fait ensuite évoluer. Sans appel
 * réseau ; `scope` restreint la réparation (bail, document). Retourne le
 * nombre de lignes réparées.
 */
export async function repairAttachedUnsentRequests(
  db: SignatureDb,
  scope: Prisma.SignatureRequestWhereInput = {}
): Promise<number> {
  const result = await db.signatureRequest.updateMany({
    where: { ...scope, status: { in: UNATTACHED_SIGNATURE_STATUSES }, envelopeId: { not: null } },
    data: { status: "SENT", sendError: null },
  });
  return result.count;
}
