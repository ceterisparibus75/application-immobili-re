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

/**
 * Classement d'un échec de LECTURE d'enveloppe (décision du 16/12/2026) :
 * - `not_found` : DocuSign répond que l'enveloppe n'existe pas — réponse 400
 *   ou 404 portant le code `ENVELOPE_DOES_NOT_EXIST`. Un 404 sans ce code
 *   (adresse d'API erronée, page d'erreur d'un intermédiaire) n'est pas
 *   « introuvable » ;
 * - `general` : panne ou refus qui ne dit rien de l'enveloppe — configuration
 *   absente, authentification refusée (401, 403), délai dépassé (408), trop
 *   de requêtes (429), erreur du serveur (5xx), coupure réseau, réponse
 *   illisible, toute erreur hors client DocuSign. Ne compte jamais comme un
 *   échec de l'enveloppe (une panne de plusieurs semaines n'abandonne pas les
 *   demandes) ;
 * - `envelope` : autre refus 4xx propre à l'enveloppe (compte dans le recul
 *   exponentiel des relectures, A558).
 */
export type EnvelopeReadErrorKind = "not_found" | "general" | "envelope";

export const ENVELOPE_NOT_FOUND_CODE = "ENVELOPE_DOES_NOT_EXIST";

export function classifyEnvelopeReadError(error: unknown): EnvelopeReadErrorKind {
  if (!error || typeof error !== "object") return "general";
  const { name, status, message } = error as { name?: unknown; status?: unknown; message?: unknown };
  if (name !== "DocuSignApiError" || typeof status !== "number") return "general";
  if ((status === 400 || status === 404) && typeof message === "string" && message.includes(ENVELOPE_NOT_FOUND_CODE)) {
    return "not_found";
  }
  if (status === 401 || status === 403 || status === 408 || status === 429 || status >= 500 || status < 400) {
    return "general";
  }
  return status === 404 ? "general" : "envelope";
}
