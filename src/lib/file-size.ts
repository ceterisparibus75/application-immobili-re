/**
 * Taille de fichier affichée à l'utilisateur — formateur unique (18/12/2026).
 *
 * Unités binaires (1 Ko = 1 024 octets), une décimale au plus, virgule décimale
 * française : « 0,8 Ko », « 12,4 Ko », « 1,2 Mo », « 3 Go ». Un petit fichier
 * s'affiche en Ko (jamais « 820 o » ni « 0 Mo ») ; un fichier non vide ne s'affiche
 * jamais « 0 Ko » (minimum « 0,1 Ko »). Taille inconnue ou invalide : « — ».
 */
const UNITS = ["Ko", "Mo", "Go", "To"] as const;

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1, useGrouping: false });

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 Ko";
  let value = bytes / 1024;
  let unit = 0;
  // Bascule à l'unité supérieure dès que l'arrondi atteint 1 024 (« 1 024 Ko » → « 1 Mo »).
  while (unit < UNITS.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.max(Math.round(value * 10) / 10, 0.1);
  return `${NUMBER.format(rounded)} ${UNITS[unit]}`;
}
