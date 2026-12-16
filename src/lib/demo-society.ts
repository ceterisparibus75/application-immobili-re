// Société de démonstration dédiée (audit A264, décision du propriétaire du
// 17/12/2026). « Explorer une démo » ne charge plus rien dans la société
// active : il crée une société séparée, marquée `isDemo`, une par utilisateur.
//
// Ce module rassemble les règles communes : filtre Prisma qui écarte les
// sociétés de démonstration (tâches planifiées, statistiques, consolidation),
// plafond de lots, nom, et reconnaissance des adresses de démonstration
// (aucun courriel n'y part).

import { prisma } from "@/lib/prisma";

/** Filtre `Society` : sociétés réelles seulement. À placer sous `society: …`. */
export const NOT_DEMO_SOCIETY = { isDemo: false } as const;

/** Plafond de lots d'une société de démonstration (hors offre, pour essayer). */
export const DEMO_SOCIETY_MAX_LOTS = 10;

/** Libellé de l'offre affiché dans les messages de plafond. */
export const DEMO_PLAN_NAME = "Démonstration";

/** Message renvoyé quand un courriel est refusé pour une société ou une adresse de démonstration. */
export const DEMO_EMAIL_BLOCKED_MESSAGE =
  "Aucun courriel n'est envoyé depuis la société de démonstration ni vers une adresse de démonstration.";

/** Nom de la société de démonstration : « Démo — <nom de l'utilisateur> ». */
export function demoSocietyName(userName: string | null | undefined): string {
  const name = (userName ?? "").trim();
  return name ? `Démo — ${name}` : "Démo — MyGestia";
}

// Domaines de premier niveau réservés (RFC 2606 et RFC 6761) : jamais une
// vraie boîte. Les données de démonstration utilisent `mygestia.example`.
const RESERVED_TLDS = [".example", ".test", ".invalid", ".localhost"];

/** Adresse de démonstration ou réservée aux exemples (ex. demo-locataire@mygestia.example). */
export function isDemoEmailAddress(email: string | null | undefined): boolean {
  const domain = (email ?? "").trim().toLowerCase().split("@")[1] ?? "";
  if (!domain) return false;
  return RESERVED_TLDS.some((tld) => domain.endsWith(tld));
}

/**
 * La société est-elle une société de démonstration ? `false` si elle n'existe
 * pas ou si la lecture échoue (les contrôles de quota retombent alors sur les
 * règles ordinaires, plus strictes).
 */
export async function isDemoSociety(societyId: string | null | undefined): Promise<boolean> {
  if (!societyId) return false;
  try {
    const found = await prisma.society.findFirst({
      where: { id: societyId, isDemo: true },
      select: { id: true },
    });
    return Boolean(found);
  } catch {
    return false;
  }
}
