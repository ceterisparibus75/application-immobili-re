/**
 * Colocation et sous-location : logement meublé ou vide (décision du 16/12/2026).
 *
 * Ces deux types de bail couvrent un logement vide comme un logement meublé ;
 * la règle légale en dépend (reconduction tacite et durée minimale : 1 an en
 * meublé, 3 ou 6 ans en vide selon le bailleur, art. 10 et 25-7 de la loi du
 * 6 juillet 1989 ; gel DPE, qui en découle). La case « Logement meublé » du
 * bail (`Lease.isFurnished`) le précise :
 * - true : meublé ; false : vide ;
 * - null : inconnu (baux antérieurs au 16/12/2026, imports) — jamais deviné :
 *   la règle la plus prudente s'applique et un avertissement invite à compléter.
 *
 * Fonctions pures, utilisables côté serveur comme côté client.
 */

/** Types de bail dont la fiche demande « Logement meublé ». */
export const FURNISHED_CHOICE_LEASE_TYPES: ReadonlySet<string> = new Set(["COLOCATION", "SOUS_LOCATION"]);

export const IS_FURNISHED_LABEL = "Logement meublé";

export function leaseAsksFurnished(leaseType: string | null | undefined): boolean {
  return leaseType ? FURNISHED_CHOICE_LEASE_TYPES.has(leaseType) : false;
}

/** Valeur enregistrée : null pour les types qui ne demandent pas la case. */
export function normalizeIsFurnished(leaseType: string | null | undefined, value: boolean | null | undefined): boolean | null {
  return leaseAsksFurnished(leaseType) ? (value ?? null) : null;
}

/** Avertissement d'une colocation ou sous-location dont la case n'est pas renseignée. */
export const IS_FURNISHED_MISSING_WARNING =
  "Logement meublé ou vide non renseigné : la règle la plus prudente est appliquée. Complétez la case « Logement meublé » du bail.";
