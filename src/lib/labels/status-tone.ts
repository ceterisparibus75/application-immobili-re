/**
 * Tons sémantiques des statuts — table de correspondance unique entre un statut métier
 * et sa couleur (jetons `success`, `warning`, `danger`, `info`, `neutral`, `highlight`
 * de `src/app/globals.css`). Les tables de statut (`lease-status.ts`, `invoice-status.ts`,
 * `statement-status.ts`) déclarent un ton par statut ; l'affichage passe par
 * `StatusBadge` (`src/components/ui/status-badge.tsx`) ou la variante de `Badge` du même nom.
 *
 * Sens : success = payé, à jour, conforme ; warning = attention, partiel, en négociation ;
 * danger = impayé, retard, litige ; info = en cours de traitement, envoyé ;
 * neutral = brouillon, annulé, terminé ; highlight = catégorie particulière.
 */
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral" | "highlight";

export const STATUS_TONES: readonly StatusTone[] = ["success", "warning", "danger", "info", "neutral", "highlight"];

/** Classes d'un badge « doux » (fond doux + texte du ton), pour un élément qui n'est pas un `Badge`. */
export const STATUS_TONE_BADGE_CLASSES: Record<StatusTone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-neutral-soft text-neutral",
  highlight: "bg-highlight-soft text-highlight",
};

/** Classe de texte seule (montant, icône) d'un ton. */
export const STATUS_TONE_TEXT_CLASSES: Record<StatusTone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
  neutral: "text-neutral",
  highlight: "text-highlight",
};

/** Bandeau doux (fond + bordure du ton) : en-tête de colonne d'un tableau en étapes, encadré. */
export const STATUS_TONE_PANEL_CLASSES: Record<StatusTone, string> = {
  success: "bg-success-soft border-success-border",
  warning: "bg-warning-soft border-warning-border",
  danger: "bg-danger-soft border-danger-border",
  info: "bg-info-soft border-info-border",
  neutral: "bg-neutral-soft border-neutral-border",
  highlight: "bg-highlight-soft border-highlight-border",
};

/**
 * Libellé et ton d'un statut lu en chaîne (colonne `String` en base, réponse d'API) :
 * un statut inconnu s'affiche tel quel, en ton neutre.
 */
export function statusDisplay<K extends string>(
  labels: Record<K, string>,
  tones: Record<K, StatusTone>,
  status: string,
): { label: string; tone: StatusTone } {
  if (Object.prototype.hasOwnProperty.call(labels, status)) {
    return { label: labels[status as K], tone: tones[status as K] };
  }
  return { label: status, tone: "neutral" };
}
