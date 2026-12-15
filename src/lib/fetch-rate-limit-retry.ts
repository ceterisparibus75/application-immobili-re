/**
 * `fetch` côté navigateur qui attend et recommence quand le limiteur du proxy
 * répond 429 (en-tête `Retry-After`, voir `tooManyRequests` dans `src/proxy.ts`).
 *
 * Sûr même pour un POST : un 429 du limiteur est rendu AVANT la route, rien n'a
 * été exécuté. Un 429 sans `Retry-After` (plafond quotidien de courriels, quota
 * IA) est un refus définitif : rendu tel quel, sans nouvel essai.
 *
 * Utilisé par les actions groupées des listes (envoi groupé de factures, archive
 * de PDF), qui enchaînent un appel par élément.
 */
export const RATE_LIMIT_MAX_RETRIES = 4;
const MAX_WAIT_MS = 15_000;

export function rateLimitWaitMs(response: Response, attempt: number): number | null {
  if (response.status !== 429) return null;
  const header = response.headers.get("retry-after");
  if (header === null) return null;
  const seconds = Number.parseInt(header, 10);
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000 * 2 ** attempt;
  return Math.min(MAX_WAIT_MS, Math.max(1000, ms));
}

export async function fetchWithRateLimitRetry(
  input: string,
  init?: RequestInit,
  options: { maxRetries?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<Response> {
  const maxRetries = options.maxRetries ?? RATE_LIMIT_MAX_RETRIES;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(input, init);
    const waitMs = attempt < maxRetries ? rateLimitWaitMs(response, attempt) : null;
    if (waitMs === null) return response;
    await sleep(waitMs);
  }
}
