/**
 * Consentement aux cookies du site (bandeau `CookieBanner`).
 *
 * Le choix est gardé dans le stockage local `cookie-consent` ("accepted" | "rejected") ;
 * `ZendeskWidget` et `ConsentAnalytics` (montés dans le gabarit racine, donc sur toutes
 * les pages) ne chargent leurs scripts qu'avec "accepted" et suivent l'évènement
 * `cookie-consent-updated`. Le lien « Gérer les cookies » (pied de page du site vitrine,
 * section 6 de la politique de confidentialité) émet `cookie-consent-open`, qui rouvre
 * le bandeau.
 */

export const COOKIE_CONSENT_KEY = "cookie-consent";
/** Émis après tout changement du choix (chargement ou arrêt des outils soumis à consentement). */
export const COOKIE_CONSENT_UPDATED_EVENT = "cookie-consent-updated";
/** Émis par « Gérer les cookies » pour rouvrir le bandeau. */
export const COOKIE_CONSENT_OPEN_EVENT = "cookie-consent-open";

export type CookieConsentDecision = "accepted" | "rejected";

/**
 * Éléments du stockage local posés par la messagerie Zendesk (`ZD-suid`, `ZD-buid`,
 * `ZD-store`… et `__zlcstore`). Le cookie `AWSALBCORS` est posé sur zopim.com : un
 * cookie tiers ne peut pas être effacé depuis notre domaine (il expire au bout de 7 jours
 * ou s'efface dans les réglages du navigateur).
 */
export function isZendeskStorageKey(key: string): boolean {
  return key.startsWith("ZD-") || key.startsWith("__zlcstore");
}

export function readCookieConsent(storage: Storage | undefined = safeLocalStorage()): CookieConsentDecision | null {
  try {
    const value = storage?.getItem(COOKIE_CONSENT_KEY);
    return value === "accepted" || value === "rejected" ? value : null;
  } catch {
    return null;
  }
}

/** Efface du stockage local tout ce que Zendesk a pu y écrire ; rend les clés effacées. */
export function clearZendeskStorage(storage: Storage | undefined = safeLocalStorage()): string[] {
  if (!storage) return [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && isZendeskStorageKey(key)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    return keys;
  } catch {
    return [];
  }
}

/**
 * Enregistre le choix dans le navigateur et prévient les composants qui en dépendent.
 * Un refus (y compris un retrait d'accord donné plus tôt) masque la messagerie déjà
 * ouverte dans la page et efface son stockage local ; le script n'est plus chargé au
 * chargement suivant.
 */
export function saveCookieConsent(decision: CookieConsentDecision): void {
  const storage = safeLocalStorage();
  try {
    storage?.setItem(COOKIE_CONSENT_KEY, decision);
  } catch {
    /* stockage indisponible (navigation privée stricte) : le choix vaut pour la page */
  }
  if (decision === "rejected") {
    hideZendeskMessenger();
    clearZendeskStorage(storage);
  }
  window.dispatchEvent(new Event(COOKIE_CONSENT_UPDATED_EVENT));
}

/** Rouvre le bandeau de cookies (lien « Gérer les cookies »). */
export function openCookieSettings(): void {
  window.dispatchEvent(new Event(COOKIE_CONSENT_OPEN_EVENT));
}

function hideZendeskMessenger(): void {
  try {
    window.zE?.("webWidget", "hide");
  } catch {
    // Une ancienne session peut encore utiliser Messaging.
  }
  try {
    window.zE?.("messenger", "hide");
    window.zE?.("messenger", "close");
  } catch {
    /* messagerie non chargée */
  }
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
