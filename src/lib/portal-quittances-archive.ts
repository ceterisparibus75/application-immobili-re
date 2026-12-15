/**
 * Archive « Télécharger tout » des quittances du portail locataire (A28, 17/12/2026).
 * Partagé entre la route `/api/portal/quittances/archive` et l'interface du portail.
 */

/**
 * Nombre maximal de quittances dans une archive (durée d'exécution et mémoire).
 * Au-delà, l'archive contient les plus récentes, le dépassement est annoncé (en-têtes,
 * LISEZMOI.txt, message du portail) et le locataire télécharge le reste par année.
 */
export const QUITTANCE_ARCHIVE_LIMIT = 240;

/** En-têtes de la réponse lus par le portail (valeurs numériques). */
export const QUITTANCE_ARCHIVE_HEADERS = {
  total: "X-Quittances-Total",
  included: "X-Quittances-Incluses",
  missing: "X-Quittances-Manquantes",
  outside: "X-Quittances-Hors-Archive",
} as const;

/** Message du portail après téléchargement, ou null si l'archive est complète. */
export function quittanceArchiveWarning(counts: { missing: number; outside: number }): string | null {
  const parts: string[] = [];
  if (counts.missing > 0) {
    parts.push(
      counts.missing > 1
        ? `${counts.missing} quittances n'ont pas pu être récupérées : leur liste figure dans le fichier LISEZMOI.txt de l'archive.`
        : "1 quittance n'a pas pu être récupérée : elle est indiquée dans le fichier LISEZMOI.txt de l'archive.",
    );
  }
  if (counts.outside > 0) {
    parts.push(
      `L'archive contient les ${QUITTANCE_ARCHIVE_LIMIT} quittances les plus récentes ; téléchargez par année pour ${
        counts.outside > 1 ? `les ${counts.outside} autres` : "la plus ancienne"
      }.`,
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}
