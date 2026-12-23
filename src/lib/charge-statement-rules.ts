export const mobilityWarning = "Bail mobilité · charges forfaitaires sans complément ni régularisation (article 25-18 de la loi du 6 juillet 1989).";

const residentialTypes = new Set(["HABITATION", "MEUBLE", "ETUDIANT", "MOBILITE", "COLOCATION", "ANAH", "GLISSANT", "MIXTE"]);

export function isResidentialLease(type?: string | null) {
  return !!type && residentialTypes.has(type);
}

export const allocationLabels: Record<string, string> = {
  TANTIEME: "Tantièmes",
  SURFACE: "Surface",
  NB_LOTS: "Nombre de lots",
  COMPTEUR: "Compteur",
  PERSONNALISE: "Clé personnalisée",
};

export function statementNotice(type?: string | null) {
  if (type === "MOBILITE") return mobilityWarning;
  if (isResidentialLease(type)) {
    return "Pour les provisions soumises à l’article 23 de la loi du 6 juillet 1989, le décompte est communiqué un mois avant la régularisation. Les justificatifs sont consultables pendant six mois à compter de l’envoi. Vous pouvez demander le récapitulatif par courrier ou par voie électronique. Si la régularisation intervient après la fin de l’année civile suivant celle de l’exigibilité des charges, vous pouvez demander à payer par douzièmes.";
  }
  if (type === "COMMERCIAL_369") {
    return "Pour les baux soumis à l’article R. 145-36 du code de commerce, vous pouvez demander les justificatifs des charges, impôts, taxes et redevances qui vous sont imputés.";
  }
  return "Contactez votre gestionnaire pour consulter les justificatifs et vérifier les modalités prévues au bail.";
}

export function statementChecklist(type: string, year: number) {
  if (type === "MOBILITE") return mobilityWarning;
  if (isResidentialLease(type)) {
    return "Vérifiez que le bail prévoit des provisions régularisables et contrôlez les postes du décret 87-713. Communiquez le décompte un mois avant la régularisation. Joignez si nécessaire la note de calcul et de consommation individuelle du chauffage et de l’eau chaude collectifs. Gardez les justificatifs accessibles six mois après l’envoi.";
  }
  if (type === "COMMERCIAL_369") {
    return `Vérifiez l’inventaire du bail, les exclusions et la part des locaux vacants. Si l’article R. 145-36 s’applique, communiquez l’état annuel au plus tard le 30 septembre ${year + 1} hors copropriété. En copropriété, le délai est de trois mois à compter de la reddition annuelle des charges.`;
  }
  return "Vérifiez les clauses du bail, les justificatifs et la répartition avant toute régularisation.";
}
