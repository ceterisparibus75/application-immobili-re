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
 *   la règle antérieure s'applique (terme et durée minimale selon le type de
 *   bail, reconduction pour la durée du bail, au moins un an) et l'avertissement
 *   « Logement meublé non renseigné : terme à vérifier » s'affiche sur la fiche
 *   du bail et dans l'alerte d'échéance, avec un lien pour renseigner la case
 *   (décision du 16/12/2026 : « ancienne règle + avertissement »).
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
export const IS_FURNISHED_MISSING_WARNING = "Logement meublé non renseigné : terme à vérifier";

/** Libellé du lien qui mène à la case (fiche du bail, alerte d'échéance). */
export const IS_FURNISHED_FILL_LINK_LABEL = "Renseigner la case « Logement meublé »";

/** Page où renseigner la case. */
export function isFurnishedFillHref(leaseId: string): string {
  return `/baux/${leaseId}/modifier`;
}

/** Colocation ou sous-location dont la case « Logement meublé » n'est pas renseignée. */
export function isFurnishedMissing(leaseType: string | null | undefined, isFurnished: boolean | null | undefined): boolean {
  return leaseAsksFurnished(leaseType) && (isFurnished === null || isFurnished === undefined);
}

/**
 * Bandeau « Logement meublé non renseigné : terme à vérifier » de la fiche du bail
 * (relecture R14 puis R15, 17/12/2026) : colocation ou sous-location sans case, bail
 * qui court encore (`term.isRunning` : en cours, reconduit, ou sortie programmée dans
 * le futur) ; rien sur un bail résilié ou dont la sortie est passée.
 */
export function showFurnishedMissingBanner(
  lease: { leaseType: string | null | undefined; isFurnished: boolean | null | undefined },
  term: { isRunning: boolean },
): boolean {
  return term.isRunning && isFurnishedMissing(lease.leaseType, lease.isFurnished);
}

/**
 * Sous-location (décision du 17/12/2026, « Estimation signalée ») : le terme reconduit
 * et les durées de référence (art. 10 et 25-7) restent calculés selon la case, mais
 * présentés comme une estimation — « Les autres dispositions de la présente loi ne
 * sont pas applicables au contrat de sous-location » (art. 8, dernière phrase). Jamais
 * « minimum légal » ni obligation.
 */
export const SUBLEASE_ESTIMATE_NOTE =
  "estimation, à vérifier selon le contrat de sous-location (l'art. 8 de la loi de 1989 écarte les art. 10 et 25-7)";

/**
 * Sous-location : la cessation du contrat principal prive le sous-locataire de tout
 * titre d'occupation (art. 8) ; le terme estimé n'en tient pas compte (relecture R17).
 */
export const SUBLEASE_PRINCIPAL_LEASE_NOTE =
  "la fin du bail principal, qui met fin à la sous-location (art. 8 de la loi de 1989), n'est pas prise en compte";
