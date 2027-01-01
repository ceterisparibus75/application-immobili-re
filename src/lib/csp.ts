import { preview92 } from "./reprise-preview";
/**
 * Content-Security-Policy appliquées par `src/proxy.ts`.
 *
 * - Espace authentifié, portail et partage de data room : nonce par requête + 'strict-dynamic' (pages dynamiques,
 *   Next.js lit le nonce dans l'en-tête et l'applique à ses scripts).
 * - Pages publiques (accueil, tarifs, pages légales) : beaucoup sont pré-rendues au build,
 *   sans nonce possible ; une politique à nonce y bloquerait les scripts de
 *   Next.js. Politique sans nonce : scripts limités à l'origine et à Zendesk
 *   (scripts en ligne de Next.js autorisés), mêmes restrictions pour le reste
 *   (objets, cadres, formulaires, base, encadrement).
 */

const ZENDESK_SCRIPT_SOURCES = "https://static.zdassets.com";

const COMMON_DIRECTIVES = [
  // 'unsafe-inline' est ignoré dès qu'un nonce est présent (CSP3) ; Radix UI /
  // @react-pdf injectent des styles en ligne sans nonce : styles en ligne permis.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data: https:",
  "font-src 'self' https://static.zdassets.com",
  // blob: : aperçu PDF côté client (@react-pdf/renderer, <embed> de Chrome).
  "object-src 'self' blob:",
  "frame-src 'self' blob: https://*.zendesk.com",
  "connect-src 'self' https://*.zendesk.com https://*.zopim.com wss://*.zendesk.com wss://*.zopim.com https://ekr.zdassets.com",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "upgrade-insecure-requests",
];

/** Politique de l'espace authentifié (nonce par requête). */
export function buildNonceCsp(nonce: string, storageUrl?: string): string {
  const project = storageUrl?.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/)?.[1];
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval' : @react-pdf/renderer (moteur Yoga en WebAssembly), sans réactiver eval().
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' 'strict-dynamic' ${ZENDESK_SCRIPT_SOURCES}`,
    ...COMMON_DIRECTIVES.map(value => project && value.startsWith("connect-src ")
      ? value + " https://" + project + ".storage.supabase.co" : value),
  ].map(item => preview92() ? item.replace(/ (?:https:|wss:)[^ ]*/g, "") : item).join("; ");
}

/** Politique des pages publiques (compatible avec les pages pré-rendues). */
export function buildPublicCsp(): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' ${ZENDESK_SCRIPT_SOURCES}`,
    ...COMMON_DIRECTIVES,
  ].map(item => preview92() ? item.replace(/ (?:https:|wss:)[^ ]*/g, "") : item).join("; ");
}

/** Réponse d'une page (et non d'une route API, d'un script ou d'un fichier) ? */
export function isPageRequest(pathname: string): boolean {
  if (pathname.startsWith("/api/") || pathname.startsWith("/_next/")) return false;
  if (pathname === "/sw.js" || pathname === "/monitoring" || pathname.startsWith("/monitoring/")) return false;
  // Fichiers statiques (manifest.json, robots, etc.) : pas de page HTML.
  const last = pathname.split("/").pop() ?? "";
  if (/\.(?:js|json|txt|xml|map|webmanifest|pdf|css)$/i.test(last)) return false;
  return true;
}

/** Ajoute la politique publique à une réponse du proxy si elle sert une page. */
export function applyPublicCsp<T extends { headers: Headers }>(response: T, pathname: string): T {
  if (isPageRequest(pathname)) {
    response.headers.set("Content-Security-Policy", buildPublicCsp());
  }
  return response;
}
