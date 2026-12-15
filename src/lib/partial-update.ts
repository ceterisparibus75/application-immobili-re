/**
 * Mises à jour partielles (audit du 17/12/2026, A59).
 *
 * Règle commune : un champ absent des données transmises (`undefined`) ne
 * modifie rien ; seul un `null` explicite (ou une chaîne vide venue d'un
 * formulaire) vide le champ. Prisma ignore les clés `undefined`.
 */

/** Date d'une mise à jour partielle : absent → inchangé, `null`/"" → vidé, sinon `Date`. */
export function partialDate(value: string | Date | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return value instanceof Date ? value : new Date(value);
}

