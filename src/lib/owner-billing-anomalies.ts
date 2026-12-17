/**
 * Détection quotidienne des propriétaires facturés deux fois (relecture R15, I4).
 *
 * L'alerte « résiliation annulée » du webhook (`alertOwnerBillingAnomalies`) dépend de
 * l'ordre des événements et peut ne jamais partir (webhook manqué, état relu par la
 * synchronisation). Ce contrôle repose sur l'ÉTAT en base, après la synchronisation du
 * cron `sync-subscriptions` : tout propriétaire qui a au moins 2 contrats en cours, dont
 * au moins un sans résiliation programmée, est signalé (Sentry via `reportError` et
 * journal d'audit), une fois par jour au plus (dédoublonné par le journal d'audit).
 * Deux contrats en cours dont TOUS sauf un ont une résiliation programmée sont la
 * coexistence normale du rattachement « Autoriser dès résiliation » : non signalés.
 * Sans "use server" : module serveur ordinaire.
 */
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { reportError } from "@/lib/non-blocking-log";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { endsInFinalState, hasContractInProgress } from "@/lib/subscription-coverage";

/** Entité du journal d'audit qui porte le signalement (dédoublonnage du jour). */
export const DOUBLE_BILLING_AUDIT_ENTITY = "OwnerDoubleBilling";

type Row = {
  id: string;
  ownerId: string | null;
  subscription: { planId: string; status: string; stripeSubscriptionId: string | null; trialEnd: Date | null; cancelAt: Date | null } | null;
};

/** Signale les propriétaires facturés deux fois ; renvoie le nombre de nouveaux signalements. */
export async function reportOwnersWithDoubleBilling(now: Date = new Date()): Promise<number> {
  const rows = ((await prisma.society.findMany({
    where: {
      ownerId: { not: null },
      ...NOT_DEMO_SOCIETY,
      subscription: { is: { stripeSubscriptionId: { not: null }, status: { not: "CANCELED" } } },
    },
    select: {
      id: true,
      ownerId: true,
      subscription: { select: { planId: true, status: true, stripeSubscriptionId: true, trialEnd: true, cancelAt: true } },
    },
  })) ?? []) as Row[];

  const byOwner = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.ownerId || !hasContractInProgress(row.subscription)) continue;
    byOwner.set(row.ownerId, [...(byOwner.get(row.ownerId) ?? []), row]);
  }

  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  let reported = 0;
  for (const [ownerId, contracts] of byOwner) {
    if (contracts.length < 2) continue;
    const durable = contracts.filter((c) => !endsInFinalState(c.subscription));
    // Au plus un contrat durable : coexistence normale (les autres se terminent).
    if (durable.length <= 1) continue;
    const anchor = [...durable].sort((a, b) => a.id.localeCompare(b.id))[0];
    const already = await prisma.auditLog.findFirst({
      where: { societyId: anchor.id, entity: DOUBLE_BILLING_AUDIT_ENTITY, entityId: ownerId, createdAt: { gte: startOfDay } },
      select: { id: true },
    });
    if (already) continue;
    const message = `Propriétaire facturé ${contracts.length} fois : ${durable.length} abonnements en cours sans résiliation programmée (règle « un abonnement par propriétaire »). À régulariser avec le client.`;
    reportError("[sync-subscriptions] propriétaire facturé deux fois", new Error(message), {
      ownerId,
      societyIds: contracts.map((c) => c.id),
      durableSocietyIds: durable.map((c) => c.id),
    });
    await createAuditLog({
      societyId: anchor.id,
      action: "UPDATE",
      entity: DOUBLE_BILLING_AUDIT_ENTITY,
      entityId: ownerId,
      details: { anomalie: message, ownerId, societes: contracts.map((c) => c.id) },
    });
    reported++;
  }
  return reported;
}
