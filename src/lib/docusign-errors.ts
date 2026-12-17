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

/** Réponse HTTP non 2xx de l'API eSignature (`body` : corps brut de la réponse). */
export class DocuSignApiError extends Error {
  readonly name = "DocuSignApiError";
  constructor(message: string, readonly status: number, readonly body?: string) {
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
 *   ou 404 dont le corps JSON porte `errorCode` = `ENVELOPE_DOES_NOT_EXIST`
 *   (comparaison exacte du code analysé, jamais une sous-chaîne du message,
 *   relecture R14). Un 404 sans ce code (adresse d'API erronée, page d'erreur
 *   d'un intermédiaire) n'est pas « introuvable » ;
 * - `general` : panne ou refus qui ne dit rien de l'enveloppe — configuration
 *   absente, authentification refusée (401), délai dépassé (408), trop
 *   de requêtes (429), erreur du serveur (5xx), coupure réseau, réponse
 *   illisible, toute erreur hors client DocuSign. Ne compte jamais comme un
 *   échec de l'enveloppe (une panne de plusieurs semaines n'abandonne pas les
 *   demandes) ;
 * - `envelope` : autre refus 4xx propre à l'enveloppe, dont le 403
 *   (décision « 403 par enveloppe » : droits refusés sur cette enveloppe, pas
 *   à toute l'application) — compte dans le recul exponentiel des relectures,
 *   puis abandon signalé (A558) ; les autres demandes continuent.
 */
export type EnvelopeReadErrorKind = "not_found" | "general" | "envelope";

export const ENVELOPE_NOT_FOUND_CODE = "ENVELOPE_DOES_NOT_EXIST";

/**
 * Code d'erreur DocuSign (`errorCode`) du corps JSON de la réponse, ou null.
 * Corps lu dans `body` ; à défaut (erreur construite sans corps), dans la
 * partie du message qui suit « -> <statut>: », format de `docuSignFetch`. Le
 * corps doit être un objet JSON valide : aucune recherche dans le texte.
 */
export function docuSignErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const { body, message, status } = error as { body?: unknown; message?: unknown; status?: unknown };
  let raw: string | null = typeof body === "string" ? body : null;
  if (raw === null && typeof message === "string" && typeof status === "number") {
    const marker = `-> ${status}: `;
    const index = message.indexOf(marker);
    if (index >= 0) raw = message.slice(index + marker.length);
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const code = (parsed as { errorCode?: unknown }).errorCode;
      return typeof code === "string" ? code : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function classifyEnvelopeReadError(error: unknown): EnvelopeReadErrorKind {
  if (!error || typeof error !== "object") return "general";
  const { name, status } = error as { name?: unknown; status?: unknown };
  if (name !== "DocuSignApiError" || typeof status !== "number") return "general";
  if ((status === 400 || status === 404) && docuSignErrorCode(error) === ENVELOPE_NOT_FOUND_CODE) {
    return "not_found";
  }
  if (status === 401 || status === 408 || status === 429 || status >= 500 || status < 400) {
    return "general";
  }
  return status === 404 ? "general" : "envelope";
}

/**
 * Codes d'erreur réseau (cause de `fetch`) tenus pour une panne de DocuSign
 * (relecture R18 : codes réseau seulement, jamais un code de fichier comme
 * `ENOENT` ou `EACCES`).
 */
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "ENETRESET",
]);

/**
 * Panne de DocuSign au sens strict (relecture R17) : erreur du client DocuSign
 * classée « générale » (configuration, authentification, 408, 429, 5xx, 404
 * sans code, réponse illisible) ou erreur réseau de `fetch` (`TypeError`
 * « fetch failed », cause portant un code réseau, délai dépassé ou appel
 * interrompu). Une erreur de programmation (`TypeError` quelconque) ou de la
 * base n'en est pas une : elle n'est jamais annoncée comme une panne de
 * DocuSign.
 */
export function isDocuSignUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message, cause } = error as { name?: unknown; message?: unknown; cause?: unknown };
  if (name === "DocuSignApiError" || name === "DocuSignAuthError" || name === "DocuSignConfigError") {
    return classifyEnvelopeReadError(error) === "general";
  }
  if (name === "AbortError" || name === "TimeoutError") return true;
  if (name === "TypeError" && message === "fetch failed") return true;
  if (cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string") {
    const code = (cause as { code: string }).code;
    return NETWORK_ERROR_CODES.has(code) || /^UND_ERR_[A-Z_]+$/.test(code);
  }
  return false;
}

/**
 * Décision « Troisième libellé » : configuration DocuSign absente ou
 * illisible (variables manquantes, clé privée illisible) — DocuSign n'a pas
 * été contacté.
 */
export function isDocuSignConfigFailure(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: unknown }).name === "DocuSignConfigError");
}

/**
 * Décision « Deux libellés » : DocuSign refuse l'accès de l'application
 * (jeton refusé en 4xx, 401 de l'API) — par opposition à une panne où
 * DocuSign ne répond pas. Le blocage du renvoi est le même ; seul le texte
 * change. Ni une configuration absente ou illisible (DocuSign n'est pas
 * contacté, décision « Troisième libellé »), ni un 403 (décision « 403 par
 * enveloppe » : refus propre à l'enveloppe) n'en sont.
 */
export function isDocuSignAccessRefused(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  if (name === "DocuSignAuthError") {
    return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
  }
  return name === "DocuSignApiError" && status === 401;
}

/**
 * Décision « Erreur ordinaire » (relecture R20) : réponse de refus de
 * DocuSign (4xx de l'API hors panne générale : 403, 400…) à la RECHERCHE d'un
 * envoi sans enveloppe. Ni panne, ni avis ; message propre au bouton.
 */
export function isDocuSignSearchRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  return name === "DocuSignApiError" && typeof status === "number" && status >= 400 && status < 500 && !isDocuSignUnavailableError(error);
}

/**
 * Relecture R19 : DocuSign n'a pas répondu du tout (délai dépassé, coupure
 * réseau) ou refuse toute connexion (configuration, jeton) — par opposition
 * à une réponse HTTP de l'API, qui peut ne concerner qu'une enveloppe. Dès la
 * première erreur de ce genre, la reprise quotidienne cesse d'appeler DocuSign
 * pour le reste du passage (le résultat serait le même, et chaque appel
 * coûterait jusqu'au délai maximal).
 */
export function isDocuSignConnectionFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name } = error as { name?: unknown };
  if (name === "DocuSignApiError") return false;
  if (name === "DocuSignConfigError" || name === "DocuSignAuthError") return true;
  return isDocuSignUnavailableError(error);
}

export const DOCUSIGN_UNAVAILABLE_LABEL = "DocuSign ne répond pas";
export const DOCUSIGN_ACCESS_REFUSED_LABEL = "DocuSign refuse l'accès de l'application : contactez le support";
export const DOCUSIGN_CONFIG_LABEL = "Configuration DocuSign absente ou illisible : contactez le support";

/** Nature d'une panne générale, portée par les signalements (`nature`). */
export type DocuSignFailureNature = "configuration" | "acces_refuse" | "sans_reponse";

export function docuSignFailureNature(error: unknown): DocuSignFailureNature {
  if (isDocuSignConfigFailure(error)) return "configuration";
  if (isDocuSignAccessRefused(error)) return "acces_refuse";
  return "sans_reponse";
}

/**
 * Libellé visible d'une panne générale selon sa nature (décisions « Deux
 * libellés » et « Troisième libellé »).
 */
export function docuSignOutageLabel(error: unknown): string {
  const nature = docuSignFailureNature(error);
  if (nature === "configuration") return DOCUSIGN_CONFIG_LABEL;
  if (nature === "acces_refuse") return DOCUSIGN_ACCESS_REFUSED_LABEL;
  return DOCUSIGN_UNAVAILABLE_LABEL;
}
