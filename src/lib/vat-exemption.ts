/**
 * Règles partagées entre le XML Factur-X (einvoice-generator.ts) et le PDF
 * lisible (invoice-pdf.tsx) : SIREN et motif d'absence de TVA. Une seule
 * fonction pour que le motif imprimé et le BT-120/BT-121 ne divergent jamais.
 * Module pur (aucune dépendance) : importable depuis le rendu PDF.
 */

/** Extrait un SIREN (9 chiffres, règle G1.89) d'un SIREN ou d'un SIRET. */
export function sirenFrom(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\s+/g, "");
  if (!/^\d{9}(\d{5})?$/.test(digits)) return null;
  return digits.slice(0, 9);
}

export type VatExemption = {
  category: "E" | "O";
  /** BT-121 — code VATEX. */
  code: string;
  /** BT-120 — motif en clair. */
  text: string;
};

const LOCATIONS_MEUBLEES = new Set(["MEUBLE", "ETUDIANT", "MOBILITE", "SAISONNIER"]);
const BAUX_DROIT_REEL = new Set(["EMPHYTEOTIQUE", "CONSTRUCTION", "REHABILITATION", "BRS"]);

/**
 * Motif d'absence de TVA d'une ligne à 0 %.
 *
 * - Franchise en base : catégorie E, VATEX-FR-FRANCHISE (art. 293 B du CGI).
 * - Dépôt de garantie : catégorie O (hors champ — somme versée en garantie, pas la
 *   contrepartie d'une prestation).
 * - Loyers : catégorie E (exonération, art. 261 D du CGI) et non O : la location est
 *   une prestation de services dans le champ de la TVA, exonérée par la loi. Le code
 *   VATEX dépend du bail : 261 D 1° (rural), 1° bis (droit réel), 2° (locaux nus),
 *   4° (meublé à usage d'habitation).
 */
export function resolveVatExemption(input: {
  vatRegime?: string | null;
  invoiceType?: string | null;
  leaseType?: string | null;
}): VatExemption {
  if (input.vatRegime === "FRANCHISE") {
    return {
      category: "E",
      code: "VATEX-FR-FRANCHISE",
      text: "TVA non applicable, article 293 B du CGI",
    };
  }
  if (input.invoiceType === "DEPOT_DE_GARANTIE") {
    return {
      category: "O",
      code: "VATEX-EU-O",
      text: "Dépôt de garantie : somme hors du champ d'application de la TVA",
    };
  }
  const leaseType = input.leaseType ?? "";
  if (LOCATIONS_MEUBLEES.has(leaseType)) {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-4",
      text: "Exonération de TVA, article 261 D 4° du CGI (location de logement meublé à usage d'habitation)",
    };
  }
  if (leaseType === "RURAL") {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-1",
      text: "Exonération de TVA, article 261 D 1° du CGI (location de terres et bâtiments à usage agricole)",
    };
  }
  if (BAUX_DROIT_REEL.has(leaseType)) {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-1BIS",
      text: "Exonération de TVA, article 261 D 1° bis du CGI (location résultant d'un bail conférant un droit réel)",
    };
  }
  return {
    category: "E",
    code: "VATEX-FR-CGI261D-2",
    text: "Exonération de TVA, article 261 D 2° du CGI (location de locaux nus)",
  };
}
