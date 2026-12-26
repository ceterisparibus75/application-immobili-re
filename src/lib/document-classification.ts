import { isDocumentCategory } from "./document-categories";

export function syndicCategory(kind: string) {
  if (kind === "CALL") return "appel_syndic";
  if (kind === "STATEMENT") return "decompte_syndic";
  return "justificatif_syndic";
}

type Piece = { category?: string | null; fileName?: string | null; syndicEvidence?: { kind: string } | null };

// Ne bloquer que les contradictions explicites. Le nom ne suffit jamais à reclasser un original.
export function incompatibleCategory({ category, fileName }: Piece) {
  if (typeof fileName !== "string") return null;
  const name = fileName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (category === "assurance" && /\b(facture|constat|polyexpert|ouverture (?:du )?(?:sinistre|dossier)|pacifica \d+ ouverture)\b/.test(name))
    return "Cette pièce semble concerner une facture ou un sinistre. Vérifiez le groupe Sinistres ou Financier avant de la classer comme attestation locataire.";
  if (category === "bail" && /^(?:\d+ )?(?:d\d+ )?(?:attestation de surface|certificat de surface|attestation d assurance|facture|quittance|avenant (?:au |a la )?(?:mandat|convention)|offre de pret)\b/.test(name))
    return "Ce fichier semble distinct du bail initial. Vérifiez le type de pièce et déposez-le dans la GED avec sa catégorie.";
  if (category === "avenant" && /^(?:contrat|convention) de sous location\b/.test(name))
    return "Choisissez Sous-location pour un contrat de sous-location.";
  return null;
}

export function classificationIssue(doc: Piece) {
  if (doc.syndicEvidence && doc.category !== syndicCategory(doc.syndicEvidence.kind))
    return "Vérifiez le type indiqué dans le suivi du syndic.";
  if (!doc.category || doc.category === "autre" || !isDocumentCategory(doc.category))
    return "Précisez le type de document après vérification.";
  if (doc.category === "bail" && /^(attestation|avenant)\b/i.test(doc.fileName ?? ""))
    return "Vérifiez qu’il s’agit bien du bail initial.";
  return incompatibleCategory(doc);
}
