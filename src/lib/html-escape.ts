/**
 * Échappe une valeur pour l'insérer dans du HTML (contenu ou attribut entre
 * guillemets). À utiliser pour toute donnée saisie par un utilisateur
 * (nom, objet, message…) interpolée dans un gabarit d'email HTML.
 */
export function escapeHtml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
