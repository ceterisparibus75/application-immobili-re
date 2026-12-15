import { reportError } from "@/lib/non-blocking-log";

/** Résultat brut des fonctions d'envoi de `src/lib/email.ts`. */
type RawEmailResult = { success: boolean; error?: string; emailId?: string } | null | undefined;

/** Résultat explicite d'un envoi : `ok` n'est vrai que si la messagerie a accepté le courriel. */
export type EmailDeliveryOutcome = { ok: true; id?: string } | { ok: false; error: string };

/**
 * Brique commune des envois automatiques (A25, A68-A72, 17/12/2026).
 *
 * Exécute l'envoi, ne lève jamais d'erreur et renvoie `{ ok, id?, error? }`. Un refus de la
 * messagerie (`success: false`), une exception ou une réponse absente donnent `ok: false`, et
 * l'échec est signalé par `reportError` (Sentry + journaux) avec le contexte fourni.
 * Règle des appelants : ne rien marquer comme envoyé, ne mettre à jour aucune date de dernier
 * envoi et ne rien compter tant que `ok` n'est pas vrai.
 */
export async function deliverEmail(
  scope: string,
  send: () => Promise<RawEmailResult>,
  context?: Record<string, unknown>,
): Promise<EmailDeliveryOutcome> {
  let error: string;
  try {
    const result = await send();
    if (result?.success) return { ok: true, id: result.emailId };
    error = result?.error ?? "La messagerie n'a pas confirmé l'envoi";
  } catch (exception) {
    error = exception instanceof Error ? exception.message : String(exception);
  }
  reportError(scope, new Error(error), context);
  return { ok: false, error };
}
