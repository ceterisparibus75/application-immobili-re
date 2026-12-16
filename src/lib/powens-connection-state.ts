/**
 * État des connexions Powens d'un utilisateur, rapporté à NOS comptes
 * (audit Codex du 16/12/2026, A246). Module pur, testé.
 *
 * Un utilisateur Powens (une `BankConnection` chez nous) peut avoir plusieurs
 * connexions Powens (une par banque). L'ancienne tâche, sans identifiant de
 * connexion enregistré, n'examinait que la PREMIÈRE connexion renvoyée : le
 * résultat dépendait de l'ordre de la réponse. Désormais :
 * - chaque compte est rattaché à sa connexion Powens (`id_connection` du
 *   compte Powens) quand l'information existe ; un compte dont la connexion
 *   exige un renouvellement n'est pas synchronisé ;
 * - avec un identifiant de connexion enregistré, seule cette connexion compte
 *   pour les comptes non rattachés ;
 * - sans identifiant ni rattachement, toutes les connexions sont examinées :
 *   le compte n'est écarté que si TOUTES exigent un renouvellement (cas sans
 *   ambiguïté) ; sinon il est synchronisé et la synchronisation elle-même
 *   signale un refus (401/403 → connexion « expired ») ;
 * - la `BankConnection` passe en « expired » seulement si tous ses comptes
 *   sont écartés (un renouvellement partiel ne coupe pas les comptes sains).
 */

import type { PowensConnectionStatus } from "@/lib/powens";

/**
 * États Powens qui exigent une nouvelle authentification forte avant la
 * prochaine synchronisation : la connexion est encore là côté Powens mais
 * la banque ne nous laissera pas lire les opérations tant que l'utilisateur
 * n'est pas repassé par la webview.
 */
export const POWENS_STATES_REQUIRING_RENEWAL = new Set<string>([
  "SCARequired",
  "webauthRequired",
  "additionalInformationNeeded",
  "decoupled",
  "validating",
  "wrongpass",
  "actionNeeded",
  "websiteUnavailable",
  "bug",
]);

export function powensStateRequiresRenewal(state: string | null | undefined): boolean {
  return Boolean(state && POWENS_STATES_REQUIRING_RENEWAL.has(state));
}

export type PowensConnectionAssessment = {
  /** Comptes (id BDD) à ne pas synchroniser : leur connexion exige un renouvellement. */
  degradedAccountIds: Set<string>;
  /** Vrai si tous les comptes de la BankConnection sont écartés. */
  expireConnection: boolean;
  /** États rencontrés sur les connexions des comptes écartés (journal). */
  detectedStates: string[];
  /**
   * Identifiant de connexion Powens à enregistrer quand il manquait et que
   * tous les comptes rattachés appartiennent à la même connexion.
   */
  linkPowensConnectionId: string | null;
};

export function assessPowensConnections(params: {
  /** Identifiant de connexion Powens enregistré sur la BankConnection. */
  powensConnectionId: string | null;
  /** Connexions de l'utilisateur, dans l'ordre (quelconque) renvoyé par Powens. */
  states: PowensConnectionStatus[];
  /** Nos comptes rattachés à cette BankConnection. */
  accounts: Array<{ id: string; powensAccountId: string }>;
  /** powensAccountId → id_connection Powens, quand l'information existe. */
  accountConnections: Map<string, number | null | undefined>;
}): PowensConnectionAssessment {
  const { powensConnectionId, states, accounts, accountConnections } = params;
  const stateById = new Map(states.map((s) => [String(s.id), s]));
  const degradedAccountIds = new Set<string>();
  const detected = new Set<string>();
  const allDegraded = states.length > 0 && states.every((s) => powensStateRequiresRenewal(s.state));

  for (const account of accounts) {
    const linked = accountConnections.get(account.powensAccountId);
    const connectionKey = linked != null ? String(linked) : powensConnectionId;
    if (connectionKey != null) {
      const status = stateById.get(connectionKey);
      if (status && powensStateRequiresRenewal(status.state)) {
        degradedAccountIds.add(account.id);
        detected.add(status.state as string);
      }
      continue;
    }
    if (allDegraded) {
      degradedAccountIds.add(account.id);
      for (const s of states) detected.add(s.state as string);
    }
  }

  const linkedIds = new Set(
    accounts
      .map((a) => accountConnections.get(a.powensAccountId))
      .filter((v): v is number => v != null)
      .map(String)
  );
  const linkPowensConnectionId =
    !powensConnectionId && linkedIds.size === 1 && accounts.every((a) => accountConnections.get(a.powensAccountId) != null)
      ? [...linkedIds][0]
      : null;

  return {
    degradedAccountIds,
    expireConnection: accounts.length > 0 && degradedAccountIds.size === accounts.length,
    detectedStates: [...detected].sort(),
    linkPowensConnectionId,
  };
}
