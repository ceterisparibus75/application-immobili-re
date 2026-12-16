/**
 * Échappement des jokers d'ILIKE pour les filtres texte de Prisma (revue adverse
 * du 16/12/2026). Constat sur Prisma 7.6 (SQL relevé avec un pool factice) :
 * `equals`, `startsWith` et `contains` avec `mode: "insensitive"` deviennent
 * `ILIKE $1`, `ILIKE ($1 || '%')` et `ILIKE ('%' || $1 || '%')` SANS échapper la
 * valeur : « LOT_1 » trouvait « LOT-1 » et « 100% » tout ce qui commence par 100.
 * La barre oblique inverse est le caractère d'échappement par défaut de
 * PostgreSQL ; elle est échappée elle aussi. À n'utiliser qu'avec ces filtres en
 * mode insensible (sans `mode`, `equals` est une égalité stricte : ne pas échapper).
 */
export function escapeLikeWildcards(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
