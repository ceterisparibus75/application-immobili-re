"use server";

import { notifyAssignment, closeAssignmentNotice } from "@/lib/assignment-notices";
import { ticketQueueWhere, ticketQueueSelect, ticketSignal } from "@/lib/ticket-queue";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { ForbiddenError, getEffectivePermissions } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  canReadWorkItem,
  canReceiveWorkItem,
  parseItemKey,
  proveWorkItemInSociety,
  WORK_ITEM_TYPE_CONFIG,
} from "@/lib/work-queue";
import {
  workItemAssignSchema,
  workItemStateSchema,
} from "@/validations/work-item";

/**
 * Actions de suivi de la file « À traiter » (décision DSI du 26/12/2026,
 * durcies après revue adversoriale du même jour — constats WQ-1/2/5/6/7/15/16/18).
 *
 * Chaîne de contrôle commune à TOUTES les actions (dans l'ordre) :
 * 1. session complète + appartenance à la société (requireSocietyActionContext) ;
 * 2. parsing de la clé puis permission « write » du module SOURCE de l'item
 *    (WORK_ITEM_TYPE_CONFIG) AVANT toute preuve d'existence — un membre sans
 *    droits d'écriture ne peut pas distinguer « clé valide » de « clé invalide"
 *    (pas d'oracle d'existence, WQ-2) ; le rôle LECTURE est refusé ici, côté
 *    serveur, pas seulement par des boutons masqués ;
 * 3. preuve que l'item est ACTUELLEMENT dans la file de la société active
 *    (proveWorkItemInSociety, filtres métier alignés sur les sources, WQ-1) ;
 * 4. écriture. Les invariants « une seule assignation par item » et « un seul
 *    état personnel par utilisateur et item » sont garantis par des index
 *    uniques partiels SQL (migration 20261226220000) ; une violation concurrente
 *    (P2002) renvoie un message « modifié entre-temps » (WQ-18).
 *
 * Les états sont PERSONNELS (DONE/IGNORED) ou d'assignation (ASSIGNED) ;
 * voir le commentaire du modèle WorkItemState (prisma/schema.prisma).
 */

class AssignmentChangedError extends Error {}

class WorkItemProofError extends Error {
  constructor() {
    super("Item introuvable dans cette société");
    this.name = "WorkItemProofError";
  }
}

class AssigneeNotMemberError extends Error {
  constructor() {
    super("Destinataire introuvable dans cette société");
    this.name = "AssigneeNotMemberError";
  }
}

/** Conflit de sérialisation ou violation d’unicité — duck typing, pattern repo. */
function isConcurrentWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "P2002" || error.code === "P2034")
  );
}

async function authorizeWorkItemAction(societyId: string, itemKey: string) {
  const context = await requireSocietyActionContext(societyId, {
    module: "dashboard",
    permission: "read",
  });

  // WQ-2 : permission du module source AVANT la preuve d'existence.
  const parsed = parseItemKey(itemKey);
  if (!parsed) throw new WorkItemProofError();
  const config = WORK_ITEM_TYPE_CONFIG[parsed.type];
  const access = await getEffectivePermissions(context.userId, societyId);
  if (!canReadWorkItem(access, parsed.type) || !access?.permissions[config.sourceModule]?.includes("write")) {
    throw new ForbiddenError(
      "Action refusée : droits d'écriture requis sur le module concerné",
    );
  }

  const billing = canReadWorkItem(access, "invoice_send");
  const proof = await proveWorkItemInSociety(societyId, itemKey, billing);
  if (!proof) throw new WorkItemProofError();

  return { context, proof, billing };
}

function actionError(error: unknown, label: string): ActionResult {
  if (error instanceof UnauthenticatedActionError) {
    return { success: false, error: error.message };
  }
  if (error instanceof ForbiddenError) {
    return { success: false, error: error.message };
  }
  if (error instanceof WorkItemProofError || error instanceof AssigneeNotMemberError) {
    return { success: false, error: error.message };
  }
  // WQ-18 : double-clic ou écriture concurrente — l'état désiré est peut-être
  // déjà atteint ; on demande un rechargement plutôt qu'une erreur générique.
  if (error instanceof AssignmentChangedError || isConcurrentWrite(error)) {
    return {
      success: false,
      error: "Cet item a été modifié entre-temps. Rechargez la page puis réessayez.",
    };
  }
  console.error(`[${label}]`, error);
  return { success: false, error: "Erreur lors de la mise à jour de l'item" };
}

/**
 * Membre assignable : membre de la société (ligne UserSociety) OU propriétaire
 * de la société (ownerId / proprietaire.userId — il n'a pas de ligne
 * UserSociety, WQ-6). Utilisé hors transaction (réponse rapide) puis REVÉRIFIÉ
 * dans la transaction (WQ-5, TOCTOU).
 */
async function findAssignableMember(
  tx: Pick<Prisma.TransactionClient, "userSociety" | "society">,
  societyId: string,
  userId: string,
): Promise<boolean> {
  const membership = await tx.userSociety.findUnique({
    where: { userId_societyId: { userId, societyId } },
    select: { id: true },
  });
  if (membership) return true;
  const society = await tx.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, proprietaire: { select: { userId: true } } },
  });
  return society?.ownerId === userId || society?.proprietaire?.userId === userId;
}

/**
 * Marque un item comme traité (DONE), ignoré avec motif (IGNORED) — état
 * personnel de l'utilisateur — ou le rouvre (suppression de son état
 * personnel). L'item reste visible pour les autres membres de la société.
 */
export async function setWorkItemState(
  societyId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const parsed = workItemStateSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const { itemKey, action, reason } = parsed.data;
    const trimmedReason = reason?.trim() ?? "";
    if (action === "ignore" && !trimmedReason) {
      return { success: false, error: "Le motif est requis pour ignorer un item" };
    }

    const { context, proof } = await authorizeWorkItemAction(societyId, itemKey);

    await prisma.$transaction(async (tx) => {
      if (proof.type === "ticket_open" && action !== "reopen") {
        const current = await tx.ticket.findFirst({
          where: { id: proof.entityId, ...ticketQueueWhere(societyId) },
          select: ticketQueueSelect,
        });
        const signal = current && ticketSignal(current);
        if (!signal || signal.ticketRevision !== parsed.data.ticketRevision) throw new AssignmentChangedError();
      }
      // Au plus une ligne personnelle par item : on retire l'ancien état
      // avant d'écrire le nouveau (l'index unique partiel SQL garantit
      // l'invariant même sous concurrence, WQ-16).
      await tx.workItemState.deleteMany({
        where: {
          societyId,
          itemKey,
          userId: context.userId,
          status: { in: ["DONE", "IGNORED"] },
        },
      });
      if (action !== "reopen") {
        const assignment = await tx.workItemState.findFirst({
          where: { societyId, itemKey, userId: context.userId, status: "ASSIGNED" },
          select: { id: true, userId: true, societyId: true },
        });
        if (assignment) await closeAssignmentNotice(tx, assignment,
          action === "done" ? "Tâche traitée." : "Tâche ignorée.");
        await tx.workItemState.create({
          data: {
            societyId,
            itemKey,
            itemType: proof.type,
            userId: context.userId,
            status: action === "done" ? "DONE" : "IGNORED",
            reason: action === "ignore" ? trimmedReason : null,
          },
        });
      }
    }, { isolationLevel: "Serializable" });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "WorkItemState",
      entityId: itemKey,
      details: {
        itemType: proof.type,
        action,
        reason: action === "ignore" ? trimmedReason : undefined,
      },
    });

    revalidatePath("/a-traiter");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (error) {
    return actionError(error, "setWorkItemState");
  }
}

/**
 * Assigne un item à un membre de la société (ou retire l'assignation avec
 * assigneeId = null). Contrôles (WQ-5/6/7) : l'assigné doit être membre ou
 * propriétaire de la société (revérifié DANS la transaction), et avoir la
 * permission « read » du module source — sinon il ne verrait pas l'item dans
 * sa propre file. Une seule assignation par item (index unique partiel SQL,
 * WQ-15) ; la nouvelle assignation archive l’état personnel du destinataire.
 *
 * La cloche affiche les affectations encore ouvertes, sans envoi externe.
 */
export async function assignWorkItem(
  societyId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const parsed = workItemAssignSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const { itemKey, assigneeId, expectedAssignmentId } = parsed.data;
    const { context, proof, billing } = await authorizeWorkItemAction(societyId, itemKey);

    if (assigneeId) {
      const assignable = await findAssignableMember(prisma, societyId, assigneeId);
      if (!assignable) {
        return { success: false, error: "Destinataire introuvable dans cette société" };
      }
      // WQ-7 : l'assigné doit pouvoir voir l'item (read du module source).
      const assigneeAccess = await getEffectivePermissions(assigneeId, societyId);
      if (proof.type === "invoice_overdue" && !billing && canReadWorkItem(assigneeAccess, "invoice_send") &&
          !await proveWorkItemInSociety(societyId, itemKey, true)) {
        return { success: false, error: "Cette tâche ne figure pas dans la file du destinataire." };
      }
      if (!canReadWorkItem(assigneeAccess, proof.type)) {
        return {
          success: false,
          error: "Ce membre n'a pas accès en lecture au module concerné",
        };
      }
      if (!assigneeAccess?.permissions.dashboard?.includes("read")) {
        return { success: false, error: "Ce membre ne peut pas ouvrir « À traiter » (accès au tableau de bord requis)." };
      }
      if (!canReceiveWorkItem(assigneeAccess, proof.type)) {
        return { success: false, error: "Ce membre ne peut pas exécuter cette tâche" };
      }
    }

    await prisma.$transaction(async (tx) => {
      if (assigneeId) {
        // WQ-5 : membership revérifié dans la transaction (TOCTOU).
        const currentAccess = await getEffectivePermissions(assigneeId, societyId, tx);
        if (!currentAccess || !await tx.user.findFirst({
          where: { id: assigneeId, isActive: true }, select: { id: true },
        })) throw new AssigneeNotMemberError();
        if (!canReceiveWorkItem(currentAccess, proof.type)) {
          throw new ForbiddenError("Les droits du destinataire ont changé. Actualisez la file.");
        }
      }
      // Ne pas remplacer une affectation plus récente depuis une page périmée.
      const current = await tx.workItemState.findFirst({
        where: { societyId, itemKey, status: "ASSIGNED" },
        select: { id: true, userId: true, societyId: true },
      });
      if ((current?.id ?? null) !== expectedAssignmentId) throw new AssignmentChangedError();
      if (current) {
        const removed = await tx.workItemState.deleteMany({
          where: { societyId, itemKey, status: "ASSIGNED", id: current.id },
        });
        if (removed.count !== 1) throw new AssignmentChangedError();
        await closeAssignmentNotice(tx, current, assigneeId ? "Affectation remplacée." : "Affectation retirée.");
      }
      if (assigneeId) {
        // La réassignation rouvre la tâche, même pour le même destinataire.
        // On conserve le motif et la date d'origine, hors des états actifs.
        for (const status of ["DONE", "IGNORED"]) {
          await tx.workItemState.updateMany({
            where: { societyId, itemKey, userId: assigneeId, status },
            data: { status: `ARCHIVED_${status}` },
          });
        }
        const assignment = await tx.workItemState.create({
          data: {
            societyId,
            itemKey,
            itemType: proof.type,
            userId: assigneeId,
            status: "ASSIGNED",
            assignedById: context.userId,
          },
        });
        await notifyAssignment(tx, assignment);
      }
    }, { isolationLevel: "Serializable" });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "WorkItemState",
      entityId: itemKey,
      details: { itemType: proof.type, assigneeId },
    });

    revalidatePath("/a-traiter");
    revalidatePath("/dashboard");
    return { success: true };
  } catch (error) {
    return actionError(error, "assignWorkItem");
  }
}
