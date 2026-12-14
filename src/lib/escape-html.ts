/**
 * Échappe une valeur avant de l'insérer dans du HTML (courriels notamment).
 * À utiliser pour toute donnée fournie par un tiers (en-têtes, objet ou
 * expéditeur d'un courriel entrant, saisie publique…).
 */
export function escapeHtml(value: string | null | undefined): string {
  if (value == null) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
