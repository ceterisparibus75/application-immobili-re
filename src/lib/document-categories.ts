export type DocumentCategoryItem = {
  readonly value: string;
  readonly label: string;
};

export type DocumentCategoryGroup = {
  readonly group: string;
  readonly items: readonly DocumentCategoryItem[];
};

export const DOCUMENT_CATEGORY_GROUPS = [
  {
    group: "Patrimoine",
    items: [
      { value: "titre_propriete", label: "Titre de propriété" },
      { value: "acte_acquisition", label: "Acte d'acquisition" },
      { value: "attestation_vente", label: "Attestation de vente" },
      { value: "decompte_notaire", label: "Décompte notarial" },
      { value: "plan", label: "Plan / Surface" },
      { value: "diagnostic", label: "Diagnostic technique" },
      { value: "permis_construire", label: "Permis de construire" },
      { value: "autorisation_travaux", label: "Autorisation de travaux" },
    ],
  },
  {
    group: "Location",
    items: [
      { value: "conge", label: "Congé / départ du locataire" },
      { value: "sous_location", label: "Sous-location" },
      { value: "annexe_bail", label: "Annexe au bail" },
      { value: "attestation_bail", label: "Attestation de bail" },
      { value: "avenant_convention", label: "Avenant à une convention" },
      { value: "bail", label: "Bail / Contrat de location" },
      { value: "avenant", label: "Avenant au bail" },
      { value: "etat_des_lieux", label: "État des lieux" },
      { value: "quittance", label: "Quittance de loyer" },
      { value: "transmis_locataire", label: "Transmis par le locataire" },
    ],
  },
  {
    group: "Juridique société",
    items: [
      { value: "statuts", label: "Statuts de société" },
      { value: "pv_ag", label: "PV d'assemblée générale" },
      { value: "kbis", label: "Extrait Kbis / RCS" },
      { value: "avenant_mandat", label: "Avenant au mandat" },
      { value: "mandat_gestion", label: "Mandat de gestion" },
      { value: "reglement_copro", label: "Règlement de copropriété" },
    ],
  },
  {
    group: "Copropriété",
    items: [
      { value: "appel_syndic", label: "Appel de fonds du syndic" },
      { value: "decompte_syndic", label: "Décompte du syndic" },
      { value: "justificatif_syndic", label: "Justificatif du syndic" },
    ],
  },
  {
    group: "Financier",
    items: [
      { value: "rib", label: "RIB / Relevé bancaire (administrateurs)" },
      { value: "comptes_annuels", label: "Comptes annuels" },
      { value: "liasse_fiscale", label: "Liasse fiscale" },
      { value: "budget", label: "Budget prévisionnel" },
      { value: "expertise", label: "Rapport d'expertise / évaluation" },
      { value: "facture", label: "Facture" },
      { value: "emprunt", label: "Emprunt" },
      { value: "justificatif_charges", label: "Justificatif de charges" },
      { value: "decompte_charges", label: "Décompte de charges" },
    ],
  },
  {
    group: "Assurance",
    items: [
      { value: "assurance", label: "Attestation d'assurance locataire" },
      { value: "assurance_pro", label: "Attestation d’assurance professionnelle" },
      { value: "police_assurance", label: "Police d'assurance immeuble" },
      { value: "attestation_decennale", label: "Attestation décennale" },
    ],
  },
  {
    group: "Sinistres",
    items: [
      { value: "facture_sinistre", label: "Facture de travaux (sinistre)" },
      { value: "constat_sinistre", label: "Constat amiable" },
      { value: "courrier_assureur", label: "Courrier de l’assureur" },
      { value: "courrier_expert", label: "Courrier de l’expert" },
    ],
  },
  {
    group: "Administratif",
    items: [
      { value: "contrat", label: "Contrat prestataire" },
      { value: "courrier", label: "Courrier / Correspondance" },
      { value: "autre", label: "Autre" },
    ],
  },
] as const satisfies readonly DocumentCategoryGroup[];

export type DocumentCategory =
  (typeof DOCUMENT_CATEGORY_GROUPS)[number]["items"][number]["value"];

export const DOCUMENT_CATEGORIES: ReadonlyArray<{ readonly value: DocumentCategory; readonly label: string }> =
  DOCUMENT_CATEGORY_GROUPS.reduce<Array<{ readonly value: DocumentCategory; readonly label: string }>>(
    (items, group) => {
      for (const item of group.items) {
        items.push(item);
      }
      return items;
    },
    [],
  );

/** La fiche immeuble dispose aussi de sa propre catégorie de dépôt. */
export function isDocumentCategory(value: unknown): boolean {
  return value === "document_immeuble" || DOCUMENT_CATEGORIES.some(item => item.value === value);
}

export const TENANT_INSURANCE_HINT =
  "Réservez cette catégorie à l’attestation fournie par le locataire. Pour une facture de réparation, un constat ou un courrier d’expert, choisissez une catégorie du groupe Sinistres.";
