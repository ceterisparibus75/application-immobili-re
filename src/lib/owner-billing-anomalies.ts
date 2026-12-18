/**
 * Détection quotidienne des propriétaires facturés deux fois (relecture R15, I4 ;
 * décision « Support seul, chaque jour » du 17/12/2026).
 *
 * L'alerte « résiliation annulée » du webhook (`alertOwnerBillingAnomalies`) dépend de
 * l'ordre des événements et peut ne jamais partir (webhook manqué, état relu par la
 * synchronisation). Ce contrôle repose sur l'ÉTAT en base, après la synchronisation du
 * cron `sync-subscriptions` : tout propriétaire qui a au moins 2 contrats en cours, dont
 * au moins 2 sans résiliation programmée, est signalé au support (Sentry via
 * `reportError`, identifiants compris), une fois par jour et par propriétaire.
 * Rien n'est écrit dans le journal d'audit (visible des administrateurs de la société) :
 * le dédoublonnage du jour repose sur une marque technique dans `VerificationToken`.
 * Deux contrats en cours dont tous sauf un ont une résiliation programmée sont la
 * coexistence normale du rattachement « Autoriser dès résiliation » : non signalés.
 * Sans "use server" : module serveur ordinaire.
 */
import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { endsInFinalState, hasContractInProgress } from "@/lib/subscription-coverage";

/** Marque technique du signalement du jour (hors journal d'audit). */
export const DOUBLE_BILLING_MARK_IDENTIFIER = "mygestia:owner-double-billing";

/** Jour civil à Paris (AAAA-MM-JJ) : une marque par propriétaire et par jour. */
function parisDay(now: Date): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Pose la marque du jour ; false si elle existe déjà (signalement déjà fait aujourd'hui). */
async function claimDailyMark(ownerId: string, now: Date): Promise<boolean> {
  try {
    await prisma.verificationToken.create({
      data: {
        identifier: DOUBLE_BILLING_MARK_IDENTIFIER,
        token: `owner-double-billing:${ownerId}:${parisDay(now)}`,
        expires: new Date(now.getTime() + 2 * 86_400_000),
      },
    });
    return true;
  } catch (error) {
    if ((error as { code?: unknown })?.code === "P2002") return false;
    throw error;
  }
}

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

  // Marques des jours passés retirées (aucune donnée utile au-delà du jour).
  await prisma.verificationToken.deleteMany({ where: { identifier: DOUBLE_BILLING_MARK_IDENTIFIER, expires: { lt: now } } });

  let reported = 0;
  for (const [ownerId, contracts] of byOwner) {
    if (contracts.length < 2) continue;
    const durable = contracts.filter((c) => !endsInFinalState(c.subscription));
    // Au plus un contrat durable : coexistence normale (les autres se terminent).
    if (durable.length <= 1) continue;
    if (!(await claimDailyMark(ownerId, now))) continue;
    const message = `Propriétaire facturé ${contracts.length} fois : ${durable.length} abonnements en cours sans résiliation programmée (règle « un abonnement par propriétaire »). À régulariser avec le client.`;
    reportError("[sync-subscriptions] propriétaire facturé deux fois", new Error(message), {
      ownerId,
      societyIds: contracts.map((c) => c.id),
      durableSocietyIds: durable.map((c) => c.id),
    });
    reported++;
  }
  return reported;
}
