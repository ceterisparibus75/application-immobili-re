export type PostalSource =
  | {
      templateId: string;
      tenantId: string;
      leaseId?: string;
      values: Record<string, string>;
    }
  | { revisionId: string };

// Politique du canal papier. Les autres formes légales restent possibles hors application.
export function registeredReason(source: PostalSource) {
  if ("revisionId" in source)
    return "Demande triennale commerciale (art. R. 145-20). Après vérification des preuves, enregistrez séparément la date de demande.";
  switch (source.templateId) {
    case "conge_bailleur_vente":
    case "conge_bailleur_reprise":
      return "Congé habitation. Vérifiez le délai de réception, chaque cotitulaire, les mentions et les annexes. Location vide : joignez la notice et, pour une vente, la reproduction des alinéas requis par l’article 15 II.";
    case "avis_travaux":
      return "Notification de travaux (art. 7 e de la loi de 1989). Précisez les modalités d’exécution.";
    case "renouvellement_bail":
      return source.values.NOUVEAU_LOYER?.trim()
        ? "Nouveau loyer proposé. En cas de réévaluation (art. 17-2), joignez les références et les mentions requises."
        : null;
    case "relance_formelle":
    case "mise_en_demeure":
      return "Ce modèle annonce un recommandé avec AR.";
    default:
      return null;
  }
}
