import { ticketQueueWhere, ticketQueueSelect, ticketSignal } from "./ticket-queue";
import { needsSending } from "./invoice-queue-filters";
import { parisMidnight } from "@/lib/accounting-dates";
import { getParisDateParts } from "@/lib/paris-date";
import { prisma } from "@/lib/prisma";
import type { Module } from "@/lib/permissions-shared";
import type { UserRole } from "@/generated/prisma/client";
import { tenantName, TENANT_SELECT, extraSources, extraTypes, failedProofs, readExtraPage, type ExtraType } from "./work-queue-sources";
import { getEffectivePermissions, hasMinRole } from "@/lib/permissions";
import {
  INVOICE_REMAINING_DUE_SELECT,
  UNPAID_EPSILON,
  invoiceRemainingDue,
  unpaidInvoiceWhere,
} from "@/lib/invoice-unpaid";
import { activeCandidateWhere } from "@/lib/candidate-status";
import { CANDIDATE_STATUS_LABELS } from "@/lib/labels/candidate-status";

/**
 * File de travail « À traiter » (décision DSI du 26/12/2026).
 *
 * Principe : les items sont des VUES CALCULÉES depuis leurs sources (factures,
 * baux, tickets…) — jamais stockés. Seuls les états de suivi (traité / ignoré /
 * assigné) sont persistés dans `WorkItemState` (migration 20261227060000,
 * script scripts/20261226_work_item_state.sql à jouer en prod AVANT le deploy).
 *
 * Règles de sécurité :
 * - chaque requête source porte le filtre `societyId` (jamais de lecture
 *   inter-sociétés) et un `select` explicite ;
 * - toute ÉCRITURE d'état re-vérifie l'item dans la société active AVANT
 *   d'écrire (`proveWorkItemInSociety`, appelé par src/actions/work-items.ts) ;
 * - les montants sont des centimes entiers (`amountCents`) ;
 * - la table WorkItemState peut être absente (migration non jouée) : la lecture
 *   dégrade alors sans états (try/catch, comme TransactionAutoTag).
 *
 * Permissions (revue adversariale 26/12/2026, WQ-8) : la page et le badge
 * exigent dashboard:read ; un item n'est EXPOSÉ que si l'utilisateur a la
 * permission « read » du module SOURCE (filtrage dans fetchWorkItems) — la file
 * ne contourne pas les gardes des pages sources ; chaque action exige en plus
 * la permission « write » du module source, vérifiée côté serveur AVANT la
 * preuve d'existence (WQ-2).
 */

export const WORK_ITEM_TYPES = [
  "invoice_overdue",
  "rent_revision",
  "lease_expiring",
  "diagnostic_expiring",
  "ticket_open",
  "candidate_active",
  ...extraTypes,
] as const;

export type WorkItemType = (typeof WORK_ITEM_TYPES)[number];

/** Mêmes 3 niveaux que src/lib/notification-urgency.ts (cloche, page notifications). */
export type WorkItemUrgency = "urgent" | "action" | "info";

export type WorkItemStatus = "DONE" | "IGNORED" | "ASSIGNED";

export interface WorkItemTypeConfig {
  minRole?: UserRole;
  label: string;
  /** Module RBAC dont la permission « write » autorise les actions sur l'item. */
  sourceModule: Module;
  urgency: WorkItemUrgency;
}

export const WORK_ITEM_TYPE_CONFIG: Record<WorkItemType, WorkItemTypeConfig> = {
  ...extraSources,
  invoice_overdue: { label: "Reste sur facture", sourceModule: "relances", urgency: "urgent" },
  rent_revision: { label: "Révision à valider", sourceModule: "baux", urgency: "action" },
  lease_expiring: { label: "Bail expirant", sourceModule: "baux", urgency: "action" },
  diagnostic_expiring: { label: "Diagnostic expirant", sourceModule: "patrimoine", urgency: "action" },
  ticket_open: { label: "Ticket locataire", sourceModule: "patrimoine", urgency: "action" },
  candidate_active: { label: "Candidature active", sourceModule: "locataires", urgency: "action" },
};

type Access = Awaited<ReturnType<typeof getEffectivePermissions>>;

export function canReadWorkItem(access: Access, type: WorkItemType): boolean {
  const { minRole, sourceModule } = WORK_ITEM_TYPE_CONFIG[type];
  if (!access?.permissions[sourceModule]?.includes("read")) return false;
  if (minRole && !hasMinRole(access.role, minRole)) return false;
  // Les assistants de reprise d’import exigent l’écriture dans le module cible.
  return !type.startsWith("import_") || access.permissions[sourceModule].includes("write");
}

export function canExecuteWorkItem(access: Access, type: WorkItemType): boolean {
  if (!access || !canReadWorkItem(access, type)) return false;
  if (type === "invoice_overdue" && hasMinRole(access.role, "COMPTABLE") &&
      access.permissions.facturation?.includes("read") && access.permissions.facturation.includes("write")) return true;
  const { sourceModule, minRole } = WORK_ITEM_TYPE_CONFIG[type];
  const minimum = minRole ?? (["invoice_send", "invoice_delivery", "bank_reconcile"].includes(type)
    ? "COMPTABLE" : "GESTIONNAIRE");
  return Boolean(access.permissions[sourceModule]?.includes("write") && hasMinRole(access.role, minimum));
}

export function canReceiveWorkItem(access: Access, type: WorkItemType): boolean {
  return !!access?.permissions.dashboard?.includes("read") && canExecuteWorkItem(access, type);
}

export interface WorkItem {
  ticketRevision?: string;
  replyAt?: Date;
  itemKey: string;
  type: WorkItemType;
  title: string;
  subtitle: string;
  href: string;
  dueDate: Date | null;
  /** Montant en centimes entiers (null si sans objet). */
  amountCents: number | null;
  urgency: WorkItemUrgency;
  sourceModule: Module;
  entityId: string;
  /** État personnel de l'utilisateur courant (DONE / IGNORED), null si aucun. */
  personalStatus: "DONE" | "IGNORED" | null;
  personalReason: string | null;
  /** Assignation courante (une seule par item), null si aucune. */
  assignedTo: { id: string; userId: string; name: string } | null;
}

export interface WorkItemStateRow {
  createdAt?: Date;
  id: string;
  itemKey: string;
  itemType: string;
  userId: string;
  status: string;
  reason: string | null;
  assignedById: string | null;
}

// Taille de lecture, jamais une limite sur les tâches éligibles.
const BATCH_SIZE = 500;

// ─── Clés d'items (pures, testées) ────────────────────────────────────────────

export function buildItemKey(type: WorkItemType, entityId: string): string {
  return `${type}:${entityId}`;
}

/**
 * Parse une clé d'item. Refuse tout ce qui ne respecte pas la forme
 * `<type>:<entityId>` avec un type connu — une clé forgée ne doit jamais
 * atteindre la base (re-vérifiée dans la société par proveWorkItemInSociety).
 */
export function parseItemKey(itemKey: string): { type: WorkItemType; entityId: string } | null {
  if (typeof itemKey !== "string" || itemKey.length === 0 || itemKey.length > 200) return null;
  const sep = itemKey.indexOf(":");
  if (sep <= 0) return null;
  const type = itemKey.slice(0, sep);
  const entityId = itemKey.slice(sep + 1);
  if (!entityId || entityId.includes(":")) return null;
  if (!(WORK_ITEM_TYPES as readonly string[]).includes(type)) return null;
  return { type: type as WorkItemType, entityId };
}

// ─── Tri et fusion (purs, testés) ────────────────────────────────────────────

const URGENCY_RANK: Record<WorkItemUrgency, number> = { urgent: 0, action: 1, info: 2 };

/**
 * Ordre d'affichage unique : urgence, puis échéance la plus proche (les items
 * sans échéance passent après), puis montant décroissant, puis clé (départage
 * stable). Montants comparés en centimes entiers, jamais en flottants.
 */
export function compareWorkItems(
  a: Pick<WorkItem, "urgency" | "dueDate" | "amountCents" | "itemKey">,
  b: Pick<WorkItem, "urgency" | "dueDate" | "amountCents" | "itemKey">,
): number {
  const urgency = URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
  if (urgency !== 0) return urgency;
  const aTime = a.dueDate ? a.dueDate.getTime() : Number.POSITIVE_INFINITY;
  const bTime = b.dueDate ? b.dueDate.getTime() : Number.POSITIVE_INFINITY;
  if (aTime !== bTime) return aTime - bTime;
  const aAmount = a.amountCents ?? Number.NEGATIVE_INFINITY;
  const bAmount = b.amountCents ?? Number.NEGATIVE_INFINITY;
  if (aAmount !== bAmount) return bAmount - aAmount;
  return a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0;
}

/** Un item est « ouvert » pour l'utilisateur s'il n'a aucun état personnel. */
export function isWorkItemOpen(item: Pick<WorkItem, "personalStatus">): boolean {
  return item.personalStatus === null;
}

/**
 * Fusionne les items calculés avec leurs états persistés :
 * - état personnel (DONE/IGNORED) = ligne dont userId = utilisateur courant ;
 * - assignation = ligne ASSIGNED (une seule par item, invariant maintenu par
 *   les actions) ; le nom de l'assigné est résolu via `userNames`.
 * Les lignes d'états orphelines (item source disparu) sont ignorées.
 */
export function mergeWorkItemStates(
  items: WorkItem[],
  states: WorkItemStateRow[],
  currentUserId: string,
  userNames: ReadonlyMap<string, string>,
): WorkItem[] {
  const byKey = new Map(items.map((item) => [item.itemKey, item]));
  for (const state of states) {
    const item = byKey.get(state.itemKey);
    if (!item) continue;
    if (state.status === "ASSIGNED") {
      if (!item.assignedTo) {
        item.assignedTo = {
          id: state.id,
          userId: state.userId,
          name: userNames.get(state.userId) ?? "Utilisateur",
        };
      }
    } else if (
      state.userId === currentUserId &&
      (state.status === "DONE" || state.status === "IGNORED") &&
      item.personalStatus === null &&
      !(item.replyAt && state.createdAt && item.replyAt >= state.createdAt)
    ) {
      item.personalStatus = state.status;
      item.personalReason = state.reason;
    }
  }
  return items;
}

// ─── Lectures serveur ─────────────────────────────────────────────────────────

function deadlineWindow(now: Date) {
  const { year, month, day } = getParisDateParts(now);
  return { gte: parisMidnight(year, month, day), lt: parisMidnight(year, month, day + 91) };
}

// Les deux consommateurs parcourent exactement les mêmes lignes, y compris
// quand une page entière est soldée ou traitée. Le compteur ne garde ni les
// fiches ni les noms en mémoire entre deux lots.
async function scanQueue(
  societyId: string,
  userId: string,
  collect?: WorkItem[],
  assigned?: string[],
): Promise<number> {
  const now = new Date();
  const deadlines = deadlineWindow(now);

  // WQ-8 (revue adversariale du 26/12/2026) : un item n'est visible que si
  // l'utilisateur a la permission « read » du module SOURCE — la file ne doit
  // pas contourner les gardes des pages sources (facturation, relances…),
  // y compris avec des permissions personnalisées. Sans appartenance résolue,
  // rien n'est renvoyé.
  const effective = await getEffectivePermissions(userId, societyId);
  const permissions = effective?.permissions ?? null;
  if (!permissions) return 0;
  const billing = canReadWorkItem(effective, "invoice_send");
  const failures = billing ? await failedProofs(societyId) : new Map<string, string>();

  async function scan<T extends { id: string }>(
    type: WorkItemType,
    read: (page: { orderBy: { id: "asc" }; take: number }, after: { id?: { gt: string } }) => Promise<T[]>,
    toItem: (row: T) => WorkItem | null,
  ): Promise<number> {
    if (!canReadWorkItem(effective, type)) return 0;
    let lastId: string | undefined;
    let open = 0;
    for (;;) {
      const rows = await read(
        { orderBy: { id: "asc" }, take: BATCH_SIZE },
        lastId === undefined ? {} : { id: { gt: lastId } },
      );
      const batch = rows.map(toItem).filter((item): item is WorkItem => item !== null);
      if (batch.length) {
        const states = await loadStates(societyId, userId, batch, Boolean(collect || assigned));
        mergeWorkItemStates(batch, states, userId, new Map());
        const active = batch.filter(isWorkItemOpen);
        open += active.length;
        if (assigned) {
          for (const item of active) {
            if (item.assignedTo?.userId === userId) assigned.push(item.itemKey);
          }
        }
        collect?.push(...batch);
      }
      if (rows.length < BATCH_SIZE) return open;
      lastId = rows[rows.length - 1].id;
    }
  }

  const deliveries = failures.entries();
  const counts = await Promise.all([
    ...extraTypes.map(type => scan(type,
      (page, after) => readExtraPage(type, societyId, now, page, after, failures, deliveries),
      ({ id, stateId, task }) => task ? {
        type, itemKey: buildItemKey(type, stateId ?? id), entityId: id,
        sourceModule: extraSources[type].sourceModule, urgency: extraSources[type].urgency,
        dueDate: null, amountCents: null, personalStatus: null, personalReason: null, assignedTo: null,
        ...task,
      } : null,
    )),
    scan("invoice_overdue", (page, after) => prisma.invoice.findMany({
        ...page,
        where: { ...unpaidInvoiceWhere({ societyId, overdueAt: now, excludeStatuses: ["LITIGIEUX"] }), ...after },
        select: {
          id: true,
          invoiceNumber: true,
          dueDate: true,
          invoiceType: true,
          sentAt: true,
          status: true,
          ...INVOICE_REMAINING_DUE_SELECT,
          tenant: { select: TENANT_SELECT },
        },
      }), (row) => {
        if (billing && (needsSending(row) || failures.has(row.id))) return null;
        const remaining = invoiceRemainingDue(row);
        if (!Number.isFinite(remaining) || remaining <= UNPAID_EPSILON) return null;
        const config = WORK_ITEM_TYPE_CONFIG.invoice_overdue;
        return {
          itemKey: buildItemKey("invoice_overdue", row.id),
          type: "invoice_overdue",
          title: `Facture échue ${row.invoiceNumber}`,
          subtitle: `${tenantName(row.tenant)} · Vérifier le solde du locataire avant relance`,
          href: `/facturation/${row.id}`,
          dueDate: row.dueDate,
          amountCents: Math.round(remaining * 100),
          urgency: config.urgency,
          sourceModule: config.sourceModule,
          entityId: row.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),
    scan("rent_revision", (page, after) => prisma.rentRevision.findMany({
        ...page,
        where: { status: "PROPOSEE", lease: { societyId, deletedAt: null, status: "EN_COURS" }, ...after },
        select: {
          id: true,
          effectiveDate: true,
          previousRentHT: true,
          newRentHT: true,
          lease: {
            select: {
              id: true,
              tenant: { select: TENANT_SELECT },
              lot: { select: { number: true, building: { select: { name: true } } } },
            },
          },
        },
      }), (revision) => {
        const config = WORK_ITEM_TYPE_CONFIG.rent_revision;
        const lot = revision.lease.lot;
        return {
          itemKey: buildItemKey("rent_revision", revision.id),
          type: "rent_revision",
          title: "Révision de loyer à valider",
          subtitle: `${tenantName(revision.lease.tenant)}${lot ? ` · lot ${lot.number} (${lot.building.name})` : ""}`,
          href: `/baux/${revision.lease.id}?tab=loyer`,
          dueDate: revision.effectiveDate,
          amountCents: Math.round((revision.newRentHT - revision.previousRentHT) * 100),
          urgency: config.urgency,
          sourceModule: config.sourceModule,
          entityId: revision.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),
    scan("lease_expiring", (page, after) => prisma.lease.findMany({
        ...page,
        where: { societyId, deletedAt: null, exitDate: null, status: "EN_COURS", endDate: deadlines, ...after },
        select: {
          id: true,
          endDate: true,
          tenant: { select: TENANT_SELECT },
          lot: { select: { number: true, building: { select: { name: true } } } },
        },
      }), (lease) => {
        const config = WORK_ITEM_TYPE_CONFIG.lease_expiring;
        const lot = lease.lot;
        return {
          itemKey: buildItemKey("lease_expiring", lease.id),
          type: "lease_expiring",
          title: "Bail arrivant à échéance",
          subtitle: `${tenantName(lease.tenant)}${lot ? ` · lot ${lot.number} (${lot.building.name})` : ""}`,
          href: `/baux/${lease.id}`,
          dueDate: lease.endDate,
          amountCents: null,
          urgency: config.urgency,
          sourceModule: config.sourceModule,
          entityId: lease.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),
    scan("diagnostic_expiring", (page, after) => prisma.diagnostic.findMany({
        ...page,
        where: { building: { societyId }, expiresAt: deadlines, ...after },
        select: {
          id: true,
          type: true,
          expiresAt: true,
          building: { select: { id: true, name: true } },
        },
      }), (diagnostic) => {
        const config = WORK_ITEM_TYPE_CONFIG.diagnostic_expiring;
        return {
          itemKey: buildItemKey("diagnostic_expiring", diagnostic.id),
          type: "diagnostic_expiring",
          title: `Diagnostic ${diagnostic.type} expirant`,
          subtitle: diagnostic.building.name,
          href: `/patrimoine/immeubles/${diagnostic.building.id}`,
          dueDate: diagnostic.expiresAt,
          amountCents: null,
          urgency: config.urgency,
          sourceModule: config.sourceModule,
          entityId: diagnostic.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),
    scan("ticket_open", (page, after) => prisma.ticket.findMany({
        ...page,
        where: { ...ticketQueueWhere(societyId), ...after },
        select: {
          id: true,
          ...ticketQueueSelect,
          ticketNumber: true,
          subject: true,
          priority: true,
          createdAt: true,
          tenant: { select: TENANT_SELECT },
        },
      }), (ticket) => {
        const signal = ticketSignal(ticket);
        if (!signal) return null;
        const config = WORK_ITEM_TYPE_CONFIG.ticket_open;
        return {
          itemKey: buildItemKey("ticket_open", ticket.id),
          type: "ticket_open",
          title: ticket.subject,
          ticketRevision: signal.ticketRevision,
          replyAt: signal.replyAt,
          subtitle: [signal.label, ticket.ticketNumber, tenantName(ticket.tenant)].filter(Boolean).join(" · "),
          href: `/tickets/${ticket.id}`,
          dueDate: null,
          amountCents: null,
          urgency: ticket.priority === "URGENTE" ? "urgent" : config.urgency,
          sourceModule: config.sourceModule,
          entityId: ticket.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),
    scan("candidate_active", (page, after) => prisma.candidate.findMany({
        ...page,
        where: { ...activeCandidateWhere(societyId), ...after },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          status: true,
          desiredMoveIn: true,
        },
      }), (candidate) => {
        const config = WORK_ITEM_TYPE_CONFIG.candidate_active;
        return {
          itemKey: buildItemKey("candidate_active", candidate.id),
          type: "candidate_active",
          title: `${candidate.firstName} ${candidate.lastName}`.trim(),
          subtitle: `Candidature ${CANDIDATE_STATUS_LABELS[candidate.status] ?? candidate.status}`,
          href: `/candidatures/${candidate.id}`,
          dueDate: candidate.desiredMoveIn,
          amountCents: null,
          urgency: config.urgency,
          sourceModule: config.sourceModule,
          entityId: candidate.id,
          personalStatus: null,
          personalReason: null,
          assignedTo: null,
        };
      }),

  ]);
  return counts.reduce((total, count) => total + count, 0);
}

async function loadStates(societyId: string, userId: string, items: WorkItem[], includeAssignments: boolean) {
  try {
    return await prisma.workItemState.findMany({
      where: {
        societyId,
        itemKey: { in: items.map((item) => item.itemKey) },
        OR: [
          { userId, status: { in: ["DONE", "IGNORED"] } },
          ...(includeAssignments ? [{ status: "ASSIGNED" }] : []),
        ],
      },
      select: { id: true, itemKey: true, itemType: true, userId: true, status: true, reason: true, createdAt: true, assignedById: true },
      orderBy: { createdAt: "asc" },
    });
  } catch (error) {
    // Compatibilité pendant la migration uniquement. Une panne ne doit pas
    // rouvrir silencieusement les tâches déjà traitées.
    if (error && typeof error === "object" && "code" in error && error.code === "P2021") return [];
    throw error;
  }
}

export async function fetchWorkItems(societyId: string, userId: string): Promise<WorkItem[]> {
  const items: WorkItem[] = [];
  await scanQueue(societyId, userId, items);
  const assignedIds = [...new Set(items.flatMap(item => item.assignedTo ? [item.assignedTo.userId] : []))];
  const userNames = new Map<string, string>();
  for (let i = 0; i < assignedIds.length; i += BATCH_SIZE) {
    const users = await prisma.user.findMany({
      where: { id: { in: assignedIds.slice(i, i + BATCH_SIZE) } },
      select: { id: true, name: true, email: true },
    });
    for (const user of users) userNames.set(user.id, user.name ?? user.email ?? "Utilisateur");
  }
  for (const item of items) {
    if (item.assignedTo) item.assignedTo.name = userNames.get(item.assignedTo.userId) ?? "Utilisateur";
  }
  return items.sort(compareWorkItems);
}

// Une affectation historique ne doit pas provoquer une lecture de toutes les
// sources chaque minute. Au-delà du seuil on garde le parcours paginé habituel
// plutôt que de multiplier les requêtes individuelles ou de tronquer le total.
export async function watchedAssignmentKeys(societyId: string, userId: string): Promise<string[]> {
  const limit = 12;
  const rows = await prisma.workItemState.findMany({
    where: { societyId, userId, status: "ASSIGNED" },
    select: { itemKey: true }, take: limit + 1,
  });
  if (!rows.length) return [];
  if (rows.length > limit) return (await workQueueSnapshot(societyId, userId)).keys;
  const effective = await getEffectivePermissions(userId, societyId);
  if (!effective?.permissions.dashboard?.includes("read")) return [];
  const closed = await prisma.workItemState.findMany({
    where: { societyId, userId, itemKey: { in: rows.map(r => r.itemKey) }, status: { in: ["DONE", "IGNORED"] } },
    select: { itemKey: true, createdAt: true },
  });
  const excluded = new Map(closed.map(r => [r.itemKey, r.createdAt]));
  const billing = canReadWorkItem(effective, "invoice_send");
  const open = await Promise.all(rows.map(async ({ itemKey }) => {
    const key = parseItemKey(itemKey);
    if (!key || !canReadWorkItem(effective, key.type)) return false;
    const closedAt = excluded.get(itemKey);
    if (closedAt && key.type !== "ticket_open") return false;
    const proof = await proveWorkItemInSociety(societyId, itemKey, billing);
    return proof && (!closedAt || (proof.replyAt && proof.replyAt >= closedAt));
  }));
  return rows.filter((_, index) => open[index]).map(row => row.itemKey);
}

export async function watchedAssignments(societyId: string, userId: string) {
  return (await watchedAssignmentKeys(societyId, userId)).length;
}

export async function workQueueSnapshot(societyId: string, userId: string) {
  const keys: string[] = [];
  const count = await scanQueue(societyId, userId, undefined, keys);
  return { count, keys };
}

export async function workQueueCounts(societyId: string, userId: string) {
  const { count, keys } = await workQueueSnapshot(societyId, userId);
  return { count, assigned: keys.length };
}

export function countOpenWorkItems(societyId: string, userId: string): Promise<number> {
  return scanQueue(societyId, userId);
}

/**
 * Preuve d'appartenance à la société AVANT toute écriture d'état (règle
 * « identifiant prouvé dans la société »). WQ-1 (revue adversariale du
 * 26/12/2026) : la preuve vérifie que l'item est ACTUELLEMENT dans la file —
 * mêmes filtres métier que fetchWorkItems — et pas seulement qu'il existe,
 * afin de ne pas écrire d'états orphelins sur des items hors file.
 * La permission du module source est contrôlée séparément par l'action.
 */
export async function proveWorkItemInSociety(
  societyId: string,
  itemKey: string,
  billing = false,
): Promise<{ type: WorkItemType; entityId: string; replyAt?: Date } | null> {
  const parsed = parseItemKey(itemKey);
  if (!parsed) return null;
  const { type, entityId } = parsed;
  const now = new Date();
  const deadlines = deadlineWindow(now);

  switch (type) {
    case "invoice_overdue": {
      const row = await prisma.invoice.findFirst({
        where: {
          id: entityId,
          ...unpaidInvoiceWhere({ societyId, overdueAt: now, excludeStatuses: ["LITIGIEUX"] }),
        },
        select: {
          id: true,
          invoiceType: true,
          sentAt: true,
          status: true,
          dueDate: true,
          ...INVOICE_REMAINING_DUE_SELECT,
        },
      });
      if (!row) return null;
      if (billing && (needsSending(row) || (await failedProofs(societyId, row.id)).has(row.id))) return null;
      // Le reste dû se calcule en JS (paiements + avoirs) : même règle que la source.
      return invoiceRemainingDue(row) > UNPAID_EPSILON ? { type, entityId } : null;
    }
    case "rent_revision": {
      const found = await prisma.rentRevision.findFirst({
        where: { id: entityId, status: "PROPOSEE", lease: { societyId, deletedAt: null, status: "EN_COURS" } },
        select: { id: true },
      });
      return found ? { type, entityId } : null;
    }
    case "lease_expiring": {
      const found = await prisma.lease.findFirst({
        where: { id: entityId, societyId, deletedAt: null, exitDate: null, status: "EN_COURS", endDate: deadlines },
        select: { id: true },
      });
      return found ? { type, entityId } : null;
    }
    case "diagnostic_expiring": {
      const found = await prisma.diagnostic.findFirst({
        where: { id: entityId, building: { societyId }, expiresAt: deadlines },
        select: { id: true },
      });
      return found ? { type, entityId } : null;
    }
    case "ticket_open": {
      const found = await prisma.ticket.findFirst({
        where: { id: entityId, ...ticketQueueWhere(societyId) },
        select: ticketQueueSelect,
      });
      const signal = found && ticketSignal(found);
      return signal ? { type, entityId, replyAt: signal.replyAt } : null;
    }
    case "candidate_active": {
      const found = await prisma.candidate.findFirst({
        where: { id: entityId, ...activeCandidateWhere(societyId) },
        select: { id: true },
      });
      return found ? { type, entityId } : null;
    }
    default: {
      const extra: ExtraType = type;
      let failures = new Map<string, string>();
      if (extra === "invoice_send") failures = await failedProofs(societyId, entityId);
      if (extra === "invoice_delivery") {
        const proof = await prisma.emailDeliveryProof.findFirst({
          where: { societyId, id: entityId }, select: { invoiceId: true },
        });
        if (!proof?.invoiceId) return null;
        failures = await failedProofs(societyId, proof.invoiceId);
      }
      const sourceId = extra === "gdpr_request" ? entityId.replace(/~(processing|interrupted)~\d+$/, "") : entityId;
      const [row] = await readExtraPage(extra, societyId, now, { orderBy: { id: "asc" }, take: 1 }, { id: sourceId }, failures);
      return row?.task && (row.stateId ?? row.id) === entityId ? { type, entityId: row.id } : null;
    }
  }
}
