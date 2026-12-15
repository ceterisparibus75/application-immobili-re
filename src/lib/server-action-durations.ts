/**
 * Durée maximale (secondes) des actions serveur qui appellent l'IA.
 *
 * En Next.js 16, une action serveur n'a pas de `maxDuration` propre : elle prend celui
 * de la page (ou du gabarit) depuis laquelle elle est appelée. Chaque valeur ci-dessous
 * doit donc être égale au `export const maxDuration` littéral de ce segment — Next.js
 * refuse une configuration de segment importée ou calculée, d'où la double écriture,
 * contrôlée par `server-action-durations.test.ts`.
 *
 * Les actions passent cette durée à `routeRetryOptions` pour borner leurs nouveaux
 * essais ; `UNDECLARED_ROUTE_DURATION_S` (60 s, `retryable.ts`) reste le repli d'une
 * route ou action sans durée déclarée.
 */

/** `aiSuggestCategories` (`cashflow-mutations.ts`) : 50 opérations au plus, 2 048 jetons en sortie.
 *  Segment : `src/app/(app)/cashflow/layout.tsx`. */
export const AI_SUGGEST_CATEGORIES_MAX_DURATION_S = 60;

/** `analyzePdfAction` (`import-pdf.ts`) : lecture d'un bail PDF (≤ 20 Mo, 2 048 jetons en sortie).
 *  Segments de l'import : `src/app/(app)/import/layout.tsx` et `src/app/(app)/baux/import/layout.tsx`
 *  (120 s). Aucune page ne l'appelle au 15/12/2026. */
export const ANALYZE_PDF_ACTION_MAX_DURATION_S = 120;

/** Segment qui porte chaque action, pour le contrôle de cohérence. */
export const SERVER_ACTION_DURATION_SEGMENTS: ReadonlyArray<{ action: string; maxDuration: number; segments: readonly string[] }> = [
  {
    action: "aiSuggestCategories",
    maxDuration: AI_SUGGEST_CATEGORIES_MAX_DURATION_S,
    segments: ["src/app/(app)/cashflow/layout.tsx"],
  },
  {
    action: "analyzePdfAction",
    maxDuration: ANALYZE_PDF_ACTION_MAX_DURATION_S,
    segments: ["src/app/(app)/import/layout.tsx", "src/app/(app)/baux/import/layout.tsx"],
  },
];
