/**
 * Erreurs du client DocuSign et classement d'un échec de création
 * d'enveloppe (audit A432).
 *
 * DocuSign eSignature REST v2.1 ne documente pas de clé d'idempotence pour
 * `POST /envelopes` (aucun en-tête de ce type dans le client
 * `src/lib/docusign.ts`) : la seule protection contre une enveloppe créée
 * dont la réponse s'est perdue est le champ personnalisé de corrélation
 * (`mygestiaSignatureRequestId`) et sa recherche. Il faut donc distinguer :
 * - un refus certain (configuration absente, authentification refusée,
 *   requête rejetée en 4xx) : aucune enveloppe n'existe, la demande peut
 *   passer en échec et être renvoyée ;
 * - un résultat indéterminé (coupure réseau, délai dépassé, 5xx, réponse
 *   illisible) : l'enveloppe a peut-être été créée, la réservation est
 *   conservée jusqu'à vérification.
 *
 * Module sans dépendance (les tests qui simulent `@/lib/docusign` le
 * conservent).
 */

/** DocuSign non configuré : aucune requête n'a été émise. */
export class DocuSignConfigError extends Error {
  readonly name = "DocuSignConfigError";
}

/** Jeton refusé : aucune requête vers les enveloppes n'a été émise. */
export class DocuSignAuthError extends Error {
  readonly name = "DocuSignAuthError";
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Réponse HTTP non 2xx de l'API eSignature. */
export class DocuSignApiError extends Error {
  readonly name = "DocuSignApiError";
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * L'échec de création d'enveloppe est-il un refus certain (aucune enveloppe
 * créée) ? Tout le reste est indéterminé. 408 (délai dépassé côté serveur)
 * reste indéterminé. Comparaison par nom : robuste aux doubles chargements de
 * module (tests, bundles).
 */
export function isDefiniteEnvelopeRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  if (name === "DocuSignConfigError" || name === "DocuSignAuthError") return true;
  if (name === "DocuSignApiError" && typeof status === "number") {
    return status >= 400 && status < 500 && status !== 408;
  }
  return false;
}
