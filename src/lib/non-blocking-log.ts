import * as Sentry from "@sentry/nextjs";

/**
 * Loggue une erreur non bloquante : ajoute un breadcrumb Sentry et un
 * console.error visible en dev sans interrompre le flux d'exécution.
 * Usage : `} catch (e) { logNonBlocking("invoice.logo.fetch", e); }`
 */
export function logNonBlocking(label: string, error: unknown): void {
  try {
    Sentry.addBreadcrumb({
      category: "non-blocking",
      level: "warning",
      message: label,
      data: {
        error: error instanceof Error ? error.message : String(error),
      },
    });
  } catch {
    // Sentry indisponible — on continue.
  }
  if (process.env.NODE_ENV !== "production") {
    console.error(`[non-blocking:${label}]`, error);
  }
}

/**
 * Signale une erreur métier à Sentry (événement, pas simple breadcrumb) et dans les
 * journaux serveur, sans interrompre le flux. À utiliser quand un traitement
 * automatique échoue pour un élément mais continue pour les autres (ex. relance
 * automatique non envoyée, A25 du 17/12/2026).
 */
export function reportError(label: string, error: unknown, context?: Record<string, unknown>): void {
  try {
    Sentry.captureException(error instanceof Error ? error : new Error(String(error)), {
      tags: { scope: label },
      extra: context,
    });
  } catch {
    // Sentry indisponible — on continue.
  }
  console.error(`[${label}]`, error, context ?? "");
}
