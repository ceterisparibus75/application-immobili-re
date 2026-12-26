const DEFAULT_CALLBACK_URL = "/proprietaire";

/**
 * N'accepte qu'un chemin interne (« /… »), jamais une URL absolue ni une URL
 * relative au protocole (« //site », « /\site »), pour éviter une redirection
 * ouverte vers un site tiers après la connexion.
 */
export function safeCallbackUrl(raw: string | null | undefined, fallback = DEFAULT_CALLBACK_URL): string {
  if (!raw || typeof raw !== "string") return fallback;
  // Caractères de contrôle et espaces : certains navigateurs les ignorent dans une URL.
  if (/[\u0000-\u001F\u007F\s]/.test(raw)) return fallback;
  if (!raw.startsWith("/")) return fallback;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (raw.includes("\\")) return fallback;
  return raw;
}

export function resumeAfterSecondFactor(resume: string | null) {
  if (resume === "drive") return "/documents/drive";
  if (resume === "powens") return "/banque/reprise";
  return null;
}
