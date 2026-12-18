/**
 * Qualité du bailleur au sens de l'art. 10 de la loi n° 89-462 du 6 juillet 1989
 * (décision du 16/12/2026).
 *
 * « En cas de reconduction tacite, la durée du contrat reconduit est de trois ans
 * pour les bailleurs personnes physiques ainsi que pour les bailleurs définis à
 * l'article 13, et de six ans pour les bailleurs personnes morales. »
 * https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000028806675
 *
 * La durée initiale minimale d'un bail d'habitation vide suit la même
 * répartition : 3 ans ou 6 ans.
 *
 * La qualité est portée par la case « Bailleur personne physique ou assimilé
 * (art. 13, ex. SCI familiale) » de la fiche de la société
 * (`Society.naturalPersonLessor`). Sa valeur par défaut se déduit de la forme
 * juridique (`defaultNaturalPersonLessor`) et reste modifiable.
 *
 * Fonctions pures, utilisables côté serveur comme côté client.
 */

/** Formes juridiques d'un bailleur personne physique (personne, entreprise individuelle). */
const NATURAL_PERSON_FORMS: ReadonlySet<string> = new Set(["PERSONNE_PHYSIQUE", "EI"]);

/**
 * Valeur par défaut de la case « Bailleur personne physique ou assimilé » :
 * cochée pour une personne physique ou une entreprise individuelle, décochée
 * pour toute personne morale (SCI, SARL, SAS…). Une SCI familiale se coche à la main.
 */
export function defaultNaturalPersonLessor(legalForm: string | null | undefined): boolean {
  return legalForm ? NATURAL_PERSON_FORMS.has(legalForm) : false;
}

/**
 * Durée, en mois, d'un bail d'habitation vide reconduit tacitement, et durée
 * initiale minimale de ce bail : 3 ans pour un bailleur personne physique ou
 * défini à l'article 13, 6 ans pour un bailleur personne morale (art. 10).
 */
export function unfurnishedLeaseTermMonths(naturalPersonLessor: boolean): number {
  return naturalPersonLessor ? 36 : 72;
}

/** Libellé de la case de la fiche de la société. */
export const NATURAL_PERSON_LESSOR_LABEL = "Bailleur personne physique ou assimilé (art. 13, ex. SCI familiale)";
