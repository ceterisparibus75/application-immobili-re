const DEFAULT_CALLBACK_URL = "/proprietaire";

/**
 * N'accepte qu'un chemin interne (« /… »), jamais une URL absolue ni une URL
 * relative au protocole (« //site », « /\site »), pour éviter une redirection
 * ouverte vers un site tiers après la connexion.
 */
export function safeCallbackUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return DEFAULT_CALLBACK_URL;
  // Caractères de contrôle et espaces : certains navigateurs les ignorent dans une URL.
  if (/[\u0000-\u001F\u007F\s]/.test(raw)) return DEFAULT_CALLBACK_URL;
  if (!raw.startsWith("/")) return DEFAULT_CALLBACK_URL;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return DEFAULT_CALLBACK_URL;
  if (raw.includes("\\")) return DEFAULT_CALLBACK_URL;
  return raw;
}
