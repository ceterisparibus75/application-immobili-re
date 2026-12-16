import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Événement interne « facture passée en retard » (audit A291, 16/12/2026).
 *
 * La tâche invoice-reminder passe les factures échues EN_RETARD puis déclenche les
 * workflows `invoice.overdue`. Avant, le déclenchement dépendait de la liste des factures
 * modifiées pendant le passage : si la suite échouait (lecture des factures, coupure),
 * l'événement était perdu, la facture étant déjà EN_RETARD au passage suivant.
 *
 * Désormais, chaque transition est enregistrée dans le journal d'audit DANS LA MÊME
 * TRANSACTION que le changement de statut (`details.etape = "transition"`). Le
 * déclenchement se fonde sur cet état persistant : une transition sans ligne
 * `details.etape = "traitement"` qui la référence est en attente et sera déclenchée au
 * passage suivant de la tâche (le lundi suivant : elle est hebdomadaire), tant que la
 * facture reste EN_RETARD ou RELANCEE. Une facture sans bail ou déjà couverte voit sa
 * transition close « sans objet » dès le premier passage ; aucune transition n'est écrite
 * pour la société de démonstration. Les lignes « traitement » portent l'entité technique
 * INVOICE_OVERDUE_HANDLED_ENTITY. La clé
 * d'idempotence est l'identifiant de la ligne de transition : chaque workflow consommateur
 * réserve son exécution `event-<transition>-<workflow>` (clé primaire), donc un rejeu après
 * un traitement non enregistré ne crée aucun doublon. Aucun changement de schéma.
 */

export const INVOICE_OVERDUE_EVENT = "invoice.overdue";
const AUDIT_ENTITY = "Invoice";
/**
 * Entité technique des lignes « traitement » (revue de A291) : masquée du journal d'audit
 * des sociétés (TECHNICAL_AUDIT_ENTITIES, src/lib/audit.ts). La transition, elle, reste une
 * ligne « Invoice » lisible : « Facture passée en retard ».
 */
export const INVOICE_OVERDUE_HANDLED_ENTITY = "InvoiceOverdueEventHandled";
/** Taille des lots d'identifiants (clause IN). */
const CHUNK = 500;

type TransitionDetails = { evenementInterne: string; etape: "transition"; message: string; statut: string };
type HandledDetails = {
  evenementInterne: string;
  etape: "traitement";
  transitionId: string;
  message: string;
  automatisations?: { concernees: number; lancees: number; dejaLancees: number };
  /** Transition close sans déclenchement (facture sans bail ou déjà couverte). */
  sansObjet?: true;
};

/** Lignes du journal d'audit à créer avec la transition (même transaction). */
export function invoiceOverdueTransitionLogs(
  rows: Array<{ id: string; societyId: string }>
): Prisma.AuditLogCreateManyInput[] {
  return rows.map((row) => ({
    societyId: row.societyId,
    action: "UPDATE",
    entity: AUDIT_ENTITY,
    entityId: row.id,
    details: {
      evenementInterne: INVOICE_OVERDUE_EVENT,
      etape: "transition",
      statut: "EN_RETARD",
      message: "Facture passée en retard (échéance dépassée)",
    } satisfies TransitionDetails,
  }));
}

/**
 * Transitions en attente de traitement, par facture (identifiants triés du plus ancien
 * au plus récent). Lecture par société (index AuditLog [societyId, entity, entityId]).
 */
export async function loadPendingInvoiceOverdueEvents(
  invoices: Array<{ id: string; societyId: string }>
): Promise<Map<string, string[]>> {
  const bySociety = new Map<string, string[]>();
  for (const invoice of invoices) {
    const ids = bySociety.get(invoice.societyId) ?? [];
    ids.push(invoice.id);
    bySociety.set(invoice.societyId, ids);
  }

  const pending = new Map<string, string[]>();
  for (const [societyId, ids] of bySociety) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = await prisma.auditLog.findMany({
        where: {
          societyId,
          entity: { in: [AUDIT_ENTITY, INVOICE_OVERDUE_HANDLED_ENTITY] },
          entityId: { in: ids.slice(i, i + CHUNK) },
          details: { path: ["evenementInterne"], equals: INVOICE_OVERDUE_EVENT },
        },
        select: { id: true, entity: true, entityId: true, details: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      });
      const handled = new Set(
        rows
          .map((row) => row.details as Partial<HandledDetails> | null)
          .filter((d): d is HandledDetails => d?.etape === "traitement" && typeof d.transitionId === "string")
          .map((d) => d.transitionId)
      );
      for (const row of rows) {
        const details = row.details as Partial<TransitionDetails> | null;
        if (row.entity !== AUDIT_ENTITY || details?.etape !== "transition" || handled.has(row.id)) continue;
        const list = pending.get(row.entityId) ?? [];
        list.push(row.id);
        pending.set(row.entityId, list);
      }
    }
  }
  return pending;
}

/**
 * Enregistre le traitement des transitions (une ligne par transition ; la plus récente porte
 * le déclenchement). `triggered = "sans-objet"` : facture sans bail ou déjà couverte au
 * premier passage — la transition est close sans rien déclencher, pour ne pas être relue
 * chaque semaine puis déclenchée des mois plus tard.
 */
export async function markInvoiceOverdueEventsHandled(
  invoice: { id: string; societyId: string },
  transitionIds: string[],
  triggered: { matched: number; started: number; alreadyStarted: number } | "sans-objet"
): Promise<void> {
  const latest = transitionIds[transitionIds.length - 1];
  await prisma.auditLog.createMany({
    data: transitionIds.map((transitionId) => ({
      societyId: invoice.societyId,
      action: "UPDATE" as const,
      entity: INVOICE_OVERDUE_HANDLED_ENTITY,
      entityId: invoice.id,
      details: {
        evenementInterne: INVOICE_OVERDUE_EVENT,
        etape: "traitement",
        transitionId,
        ...(triggered === "sans-objet"
          ? { sansObjet: true as const, message: "Sans objet : facture sans bail ou déjà couverte, aucune automatisation déclenchée" }
          : transitionId === latest
            ? {
                message: `Automatisations « facture en retard » déclenchées (${triggered.matched} concernée(s))`,
                automatisations: { concernees: triggered.matched, lancees: triggered.started, dejaLancees: triggered.alreadyStarted },
              }
            : { message: "Passage en retard antérieur, remplacé par le plus récent" }),
      } satisfies HandledDetails,
    })),
  });
}
