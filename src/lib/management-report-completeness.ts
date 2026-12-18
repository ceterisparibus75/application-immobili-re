// Comptes rendus d'agence : champs à connaître avant confirmation (audit A575, 17/12/2026).
//
// Les colonnes de `ManagementReport` sont obligatoires : quand la lecture IA
// ne trouve pas une date ou un montant, la ligne garde une valeur de
// remplacement (date du jour, 0). Le champ reste « inconnu » tant que
// l'utilisateur ne l'a pas saisi : la réponse brute de l'IA (`aiRawResponse`)
// porte `null` pour ce champ, et la saisie manuelle l'ajoute à la liste
// `aiRawResponse.champsSaisis`. Un compte rendu saisi à la main
// (`aiAnalyzed = false`) n'a aucun champ inconnu.
//
// Fichier sans dépendance serveur : utilisé par l'action et par le formulaire.

export const MANAGEMENT_REPORT_REQUIRED_FIELDS = [
  "periodStart",
  "periodEnd",
  "grossRent",
  "feeAmountHT",
  "feeAmountTTC",
  "netTransfer",
] as const;

export type ManagementReportRequiredField = (typeof MANAGEMENT_REPORT_REQUIRED_FIELDS)[number];

export const MANAGEMENT_REPORT_FIELD_LABELS: Record<ManagementReportRequiredField, string> = {
  periodStart: "Début de période",
  periodEnd: "Fin de période",
  grossRent: "Loyer brut",
  feeAmountHT: "Honoraires HT",
  feeAmountTTC: "Honoraires TTC",
  netTransfer: "Virement net",
};

/** Clé de `aiRawResponse` listant les champs saisis par l'utilisateur après la lecture IA. */
export const MANUAL_FIELDS_KEY = "champsSaisis";

const DATE_FIELDS = new Set<ManagementReportRequiredField>(["periodStart", "periodEnd"]);

/**
 * Date calendaire « AAAA-MM-JJ » (éventuellement suivie d'une heure) existante,
 * à minuit UTC ; toute autre valeur (« janvier 2025 », « 2025-02-30 », null)
 * est inconnue.
 */
export function parseReportDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/**
 * Montant lu par l'IA : nombre fini, ou chaîne numérique au format français ou
 * anglais (« 1 056,00 », « 1056.00 », « 1.056,00 », « 1,056.00 », « 1 056 € »).
 * Toute autre valeur (null, « nombre ou null », « 12a », chaîne vide) est
 * inconnue (null).
 */
export function parseReportAmount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const compact = value.replace(/[\s\u00a0\u202f€]/g, "").replace(/EUR$/i, "");
  // « 1.056 » ou « 1,056 » : millier ou décimale ? Inconnu, à saisir.
  if (/^-?\d{1,3}[.,]\d{3}$/.test(compact)) return null;
  let normalized: string;
  if (/^-?\d+([.,]\d+)?$/.test(compact)) {
    normalized = compact.replace(",", ".");
  } else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(compact)) {
    normalized = compact.replace(/\./g, "").replace(",", ".");
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(compact)) {
    normalized = compact.replace(/,/g, "");
  } else {
    return null;
  }
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : null;
}

function manualFields(raw: Record<string, unknown>): string[] {
  const list = raw[MANUAL_FIELDS_KEY];
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
}

export type CompletenessSource = { aiAnalyzed: boolean; aiRawResponse: unknown };

/** Champs obligatoires restés inconnus après la lecture IA (ordre fixe). */
export function missingManagementReportFields(report: CompletenessSource): ManagementReportRequiredField[] {
  if (!report.aiAnalyzed) return [];
  const raw =
    report.aiRawResponse && typeof report.aiRawResponse === "object" && !Array.isArray(report.aiRawResponse)
      ? (report.aiRawResponse as Record<string, unknown>)
      : {};
  const saisis = new Set(manualFields(raw));
  return MANAGEMENT_REPORT_REQUIRED_FIELDS.filter((field) => {
    if (saisis.has(field)) return false;
    return DATE_FIELDS.has(field) ? parseReportDate(raw[field]) === null : parseReportAmount(raw[field]) === null;
  });
}

/**
 * Champs « Non lu » à afficher dans l'historique : seulement pour un compte
 * rendu non rapproché. Un compte rendu rapproché a été confirmé avec des
 * valeurs complètes (saisies ou lues) : il n'affiche jamais « Non lu ».
 */
export function historyMissingFields(
  report: CompletenessSource & { isReconciled: boolean },
): ManagementReportRequiredField[] {
  return report.isReconciled ? [] : missingManagementReportFields(report);
}

/** Réponse brute de l'IA complétée de la liste des champs saisis par l'utilisateur. */
export function withManualFields(aiRawResponse: unknown, fields: readonly string[]): Record<string, unknown> {
  const raw =
    aiRawResponse && typeof aiRawResponse === "object" && !Array.isArray(aiRawResponse)
      ? (aiRawResponse as Record<string, unknown>)
      : {};
  return { ...raw, [MANUAL_FIELDS_KEY]: [...new Set([...manualFields(raw), ...fields])] };
}

export type ConfirmationSource = CompletenessSource & {
  periodStart: Date;
  periodEnd: Date;
  grossRent: number;
  feeAmountHT: number;
  feeAmountTTC: number;
  chargesAmount: number | null;
  netTransfer: number;
};

/**
 * Motif qui interdit la confirmation, ou null : champ inconnu ou dates
 * inversées. Un virement nul ou négatif ne bloque pas (`noTransferNotice`).
 */
export function managementReportBlockingReason(report: ConfirmationSource): string | null {
  const missing = missingManagementReportFields(report);
  if (missing.length > 0) {
    return `Complétez le compte rendu avant de le confirmer : ${missing
      .map((f) => MANAGEMENT_REPORT_FIELD_LABELS[f])
      .join(", ")}.`;
  }
  // A600 : même domaine que la correction manuelle. Le virement net,
  // contrairement aux montants facturés, peut être négatif.
  for (const field of ["grossRent", "feeAmountHT", "feeAmountTTC", "chargesAmount"] as const) {
    const value = report[field];
    if (field === "chargesAmount" && value == null) continue;
    if (!Number.isFinite(value) || value == null || value < 0) {
      const label = field === "chargesAmount" ? "Charges" : MANAGEMENT_REPORT_FIELD_LABELS[field];
      return `${label} : saisissez un montant positif ou nul avant de confirmer.`;
    }
  }
  if (new Date(report.periodEnd).getTime() < new Date(report.periodStart).getTime()) {
    return "La fin de période précède son début : corrigez les dates du compte rendu.";
  }
  return null;
}

/**
 * Annonce d'un virement net nul ou négatif (décision du 17/12/2026,
 * « Confirmer sans règlement ») : la facture est marquée payée, sans règlement
 * bancaire pour le propriétaire ; un net négatif est une somme due à l'agence.
 * Renvoie null pour un virement positif.
 */
export function noTransferNotice(netTransfer: number): string | null {
  if (netTransfer > 0) return null;
  const base =
    "La facture du locataire sera marquée payée : le loyer est enregistré comme encaissé par l'agence, sans virement à rapprocher pour le propriétaire.";
  if (netTransfer === 0) return `Aucun virement de l'agence. ${base}`;
  const due = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(-netTransfer);
  return `Somme due à l'agence : ${due}. ${base}`;
}
