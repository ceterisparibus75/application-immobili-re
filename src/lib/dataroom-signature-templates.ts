export const standardAgreements = {
  "Accord de confidentialité":
    "Je soussigné(e) {{nom_destinataire}} ({{email_destinataire}}) m’engage envers {{societe_proprietaire}} à préserver la confidentialité des informations du dossier {{reference_dataroom}} et à ne les utiliser que pour étudier cette opération.",
  "Engagement de non-diffusion":
    "Je soussigné(e) {{nom_destinataire}} m’engage à ne pas transmettre les documents du dossier {{reference_dataroom}} sans l’accord préalable de {{societe_proprietaire}}.",
  "Autorisation de visite":
    "{{societe_proprietaire}} autorise {{nom_destinataire}} à visiter l’actif du dossier {{reference_dataroom}} selon les modalités précisées ci-après.",
  "Attestation de consultation":
    "Je soussigné(e) {{nom_destinataire}} atteste avoir consulté les pièces désignées ci-après du dossier {{reference_dataroom}}.",
  "Lettre d’intention":
    "{{nom_destinataire}} manifeste son intérêt pour l’opération {{reference_dataroom}}. Les conditions envisagées figurent ci-après.",
  "Offre d’acquisition":
    "{{nom_destinataire}} adresse à {{societe_proprietaire}} une offre relative à {{reference_dataroom}} selon les modalités précisées ci-après.",
  "Accord d’exclusivité":
    "{{societe_proprietaire}} et {{nom_destinataire}} conviennent des conditions d’exclusivité précisées ci-après pour {{reference_dataroom}}.",
  "Bordereau de remise documentaire":
    "{{nom_destinataire}} confirme réception des pièces énumérées ci-après du dossier {{reference_dataroom}}.",
};
export const mergeKeys = [
  "societe_proprietaire",
  "reference_dataroom",
  "nom_destinataire",
  "email_destinataire",
  "date_edition",
] as const;
export type MergeFields = Record<(typeof mergeKeys)[number], string>;
export function mergeAgreement(text: string, values: MergeFields) {
  return text.replace(/\{\{([^{}]*)\}\}/g, (_, key: string) => {
    if (!mergeKeys.includes(key as keyof MergeFields)) throw Error("Champ inconnu");
    return values[key as keyof MergeFields];
  });
}
