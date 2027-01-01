import { AuditAction } from "@/generated/prisma/client";
import { prisma } from "./prisma";

interface AuditLogParams {
  societyId: string;
  userId?: string;
  action: AuditAction;
  entity: string;
  entityId: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
}

/**
 * Entités techniques écrites dans le journal d'audit comme registre interne
 * (revue adverse du 16/12/2026) : curseur de reprise de la facturation
 * électronique (`SYNC_CURSOR_ENTITY`, `einvoicing-sync.ts`) et instantané du
 * résumé quotidien (`DIGEST_SNAPSHOT_ENTITY`, `digest-indexation-snapshot.ts`),
 * traitement de l'événement interne « facture passée en retard »
 * (`INVOICE_OVERDUE_HANDLED_ENTITY`, `invoice-overdue-events.ts`, A291).
 * Jamais montrées à la société (liste, filtres, recherche, export CSV) ; la
 * purge d'un an les supprime comme le reste. Valeurs recopiées ici (pas
 * d'import, pour éviter un cycle) — égalité vérifiée par `audit.test.ts`.
 */
export const TECHNICAL_AUDIT_ENTITIES = [
  "EInvoicingSyncCursor",
  "DailyDigest",
  "InvoiceOverdueEventHandled",
  // Échéance d'origine d'une réservation d'envoi de rapport (relecture R18,
  // `REPORT_SCHEDULE_CLAIM_ENTITY`, src/lib/reports/schedule-claim.ts).
  "ReportScheduleClaim",
] as const;

/** Condition à ajouter au `where` de toute lecture du journal destinée à la société. */
const HIDE_TECHNICAL_ENTITIES = { entity: { notIn: [...TECHNICAL_AUDIT_ENTITIES] } };

type UserSocietyAuditLogParams = Omit<AuditLogParams, "societyId"> & {
  userId: string;
  societyIds?: string[];
};

// Pour les remises qui exigent une trace avant réponse. Propager tout échec.
export async function writeRequiredAuditLog(params: AuditLogParams) {
  await prisma.auditLog.create({
    data: {
      societyId: params.societyId,
      userId: params.userId,
      action: params.action,
      entity: params.entity,
      entityId: params.entityId,
      details: params.details ? JSON.parse(JSON.stringify(params.details)) : undefined,
      ipAddress: params.ipAddress,
    },
  });
}

/**
 * Enregistre une action dans le journal d'audit.
 * Appeler cette fonction après chaque action sensible (CRUD, export, envoi email, etc.)
 */
export async function createAuditLog(params: AuditLogParams) {
  try {
    await writeRequiredAuditLog(params);
  } catch (error) {
    // L'audit ne doit pas bloquer l'action principale. L'échec reste journalisé,
    // avec l'écriture visée : `userId` doit être un vrai User.id ou rien
    // (AuditLog_userId_fkey — un « system » ou un id de locataire échoue).
    console.error(
      "[AUDIT] Failed to create audit log:",
      { action: params.action, entity: params.entity, entityId: params.entityId, societyId: params.societyId, userId: params.userId ?? null },
      error,
    );
  }
}

/**
 * Enregistre une action utilisateur sur toutes les sociétés auxquelles il est rattaché.
 * Utile pour les événements d'authentification, car le login n'a pas encore de société active.
 */
export async function createAuditLogsForUserSocieties(params: UserSocietyAuditLogParams) {
  try {
    const societyIds =
      params.societyIds ??
      (
        await prisma.userSociety.findMany({
          where: { userId: params.userId },
          select: { societyId: true },
        })
      ).map((membership) => membership.societyId);

    // Les propriétaires peuvent administrer sans ligne UserSociety.
    const owned = params.action === "LOGIN"
      ? await prisma.society.findMany({
          where: { OR: [{ ownerId: params.userId }, { proprietaire: { userId: params.userId } }] },
          select: { id: true },
        }).catch(() => [])
      : [];
    const uniqueSocietyIds = [...new Set([...societyIds, ...owned.map(row => row.id)])].filter(Boolean);
    if (uniqueSocietyIds.length === 0) return;

    await Promise.allSettled(
      uniqueSocietyIds.map((societyId) =>
        createAuditLog({
          ...params,
          societyId,
        })
      )
    );
  } catch (error) {
    console.error("[AUDIT] Failed to create user society audit logs:", error);
  }
}

/**
 * Récupère les logs d'audit pour une société, paginés.
 */
export async function getAuditLogs(
  societyId: string,
  options: {
    page?: number;
    perPage?: number;
    entity?: string;
    action?: AuditAction;
    userId?: string;
    startDate?: Date;
    endDate?: Date;
    search?: string;
  } = {}
) {
  const {
    page = 1,
    perPage = 50,
    entity,
    action,
    userId,
    startDate,
    endDate,
    search,
  } = options;

  const where: Record<string, unknown> = {
    societyId,
    AND: [HIDE_TECHNICAL_ENTITIES],
    ...(entity && { entity }),
    ...(action && { action }),
    ...(userId && { userId }),
    ...(startDate || endDate
      ? {
          createdAt: {
            ...(startDate && { gte: startDate }),
            ...(endDate && { lte: endDate }),
          },
        }
      : {}),
  };

  if (search) {
    where.OR = [
      { entity: { contains: search, mode: "insensitive" } },
      { entityId: { contains: search, mode: "insensitive" } },
      { user: { name: { contains: search, mode: "insensitive" } } },
      { user: { email: { contains: search, mode: "insensitive" } } },
    ];
  }

  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return {
    logs,
    total,
    page,
    perPage,
    totalPages: Math.ceil(total / perPage),
  };
}

/**
 * Récupère tous les logs d'audit pour export CSV (sans pagination).
 */
export async function getAuditLogsForExport(
  societyId: string,
  options: {
    entity?: string;
    action?: AuditAction;
    userId?: string;
    startDate?: Date;
    endDate?: Date;
    search?: string;
  } = {}
) {
  const { entity, action, userId, startDate, endDate, search } = options;

  const where: Record<string, unknown> = {
    societyId,
    AND: [HIDE_TECHNICAL_ENTITIES],
    ...(entity && { entity }),
    ...(action && { action }),
    ...(userId && { userId }),
    ...(startDate || endDate
      ? {
          createdAt: {
            ...(startDate && { gte: startDate }),
            ...(endDate && { lte: endDate }),
          },
        }
      : {}),
  };

  if (search) {
    where.OR = [
      { entity: { contains: search, mode: "insensitive" } },
      { entityId: { contains: search, mode: "insensitive" } },
      { user: { name: { contains: search, mode: "insensitive" } } },
      { user: { email: { contains: search, mode: "insensitive" } } },
    ];
  }

  return prisma.auditLog.findMany({
    where,
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "desc" },
    take: 10000,
  });
}
