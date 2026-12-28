import { toCents } from "./money-cents";

export const documents = {
  copy: "Copie identique de F-01",
  replacement: "R-01 · désignation rectifiée, même montant",
  conflict: "F-01 · montant différent",
  other: "Autre société ou autre contrat",
} as const;

export const receipts = {
  missing: "Aucune preuve",
  original: "Reçu de F-01",
  verified: "Reçu de R-01, bon destinataire et même fichier",
  disputed: "R-01 contestée ou destinataire différent",
} as const;

export const movements = {
  distinct: "V-02 · versement distinct confirmé",
  replay: "V-01 · même référence que le premier",
  unknown: "V-02 · confirmation manquante",
  mismatch: "V-02 · autre dossier",
} as const;

export type MatchScenario = {
  document: keyof typeof documents;
  receipt: keyof typeof receipts;
  movement: keyof typeof movements;
  first: string;
  second: string;
};

export const example: MatchScenario = {
  document: "replacement", receipt: "original", movement: "distinct",
  first: "400,00", second: "350,00",
};

function parseAmount(text: string) {
  const value = text.trim();
  if (!/^\d{1,8}([.,]\d{1,2})?$/.test(value)) return null;
  const cents = toCents(Number(value.replace(",", ".")));
  return cents > 0 ? cents : null;
}

// Une seule créance fictive. Même en cas de litige, le montant de départ ne change pas.
export const invoiceCents = 120000;
export function previewMatch(input: MatchScenario) {
  const first = parseAmount(input.first);
  const second = parseAmount(input.second);
  if (first === null || second === null) return null;

  const review: string[] = [];
  const notes: string[] = [];
  switch (input.document) {
    case "copy":
      notes.push("Copie F-01 écartée. Une seule facture comptée.");
      break;
    case "replacement":
      notes.push("R-01 rectifie le libellé de F-01. Montant et échéance inchangés.");
      if (input.receipt === "verified") {
        notes.push("Preuve de R-01 concordante. Le délai de 24 h et les autres contrôles restent requis avant toute relance.");
      } else {
        review.push("R-01 sans preuve valable. Suspendre les relances automatiques et revoir la remise sous un jour ouvré.");
      }
      break;
    default:
      review.push("Pièce non rapprochée. Vérifier société, contrat et montant avant toute affectation.");
  }
  let paid = first;
  switch (input.movement) {
    case "distinct":
      paid += second;
      notes.push("V-01 et V-02 comptés séparément.");
      break;
    case "replay":
      if (first === second) notes.push("Doublon V-01 écarté.");
      else review.push("V-01 présente deux montants différents. Seul le premier est retenu à titre provisoire.");
      break;
    default:
      review.push("V-02 exclu du calcul. Vérifier son affectation et sa confirmation.");
  }
  const balance = invoiceCents - paid;
  if (balance < 0) review.push("Excédent à vérifier. Aucun remboursement proposé.");
  return { paid, balance, notes, review };
}
