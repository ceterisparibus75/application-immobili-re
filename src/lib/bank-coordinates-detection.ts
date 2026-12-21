import { IBAN_LENGTHS, maskIbansInText } from "./iban-text-mask";

export const BANK_TEXT_ERROR = "Coordonnées bancaires interdites dans le texte de la facture. Utilisez les paramètres bancaires.";

export function containsBankCoordinates(value: unknown): boolean {
  if (typeof value !== "string" || !value) return false;
  const text = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
  if (maskIbansInText(text) !== text) return true;
  if (/\b(?:BIC|SWIFT|IBAN)\s*[:=-]?\s*[A-Z0-9]{6,}/i.test(text)) return true;
  // Refuser aussi les numéros mal recopiés. Un BIC isolé doit porter un code pays.
  const compact = text.toUpperCase().replace(/[\s.\p{Pd}]/gu, "");
  for (const match of compact.matchAll(/[A-Z]{2}\d{2}/g)) {
    const length = IBAN_LENGTHS[match[0].slice(0, 2)];
    if (!length) continue;
    const token = compact.slice(match.index, match.index + length);
    if (token.length === length && /^[A-Z0-9]+$/.test(token) && /\d{6}/.test(token)) return true;
  }
  for (const match of text.matchAll(/(?<![\p{L}\p{M}\p{N}_])[A-Z]{4}([A-Z]{2})[A-Z0-9]{2}(?:[A-Z0-9]{3})?(?![\p{L}\p{M}\p{N}_])/giu)) {
    const code = match[0].toUpperCase();
    // « PAIEMENT » contient le code pays ME. Un mot ordinaire de huit lettres
    // ne suffit pas à lui seul à identifier une banque.
    if (/^(PAIEMENT|VIREMENT|LOGEMENT|BATIMENT|REGLEMENT|GARANTIE|MENSUELLE|CHAUFFAGE)$/.test(code)) continue;
    if (!/^[A-Z]{4}FR/.test(code) && code.length === 8 && (code !== match[0] || text.trim() !== code) && !/\d|XXX$/.test(code) && !/^(?:BNPA|SOGE|CEPA|AGR[IF]|CCBP|PSST|CRLY|CMC[IF]|TRZO|BDFE|DEUT|BARC|BOFA|CHAS)/.test(code)) continue;
    if (IBAN_LENGTHS[match[1].toUpperCase()] || /^(US|CA|AU|JP|SG|HK|IN|CN)$/i.test(match[1])) return true;
  }
  return false;
}

export function unsafeInvoiceText(data: {
  society?: { name?: unknown; signatoryName?: unknown; legalMentions?: unknown } | null;
  tenant?: { name?: unknown; displayName?: unknown; companyName?: unknown; firstName?: unknown; lastName?: unknown } | null;
  note?: unknown; lines?: readonly { label?: unknown }[] | null }) {
  const { society, tenant } = data;
  return [data.note, society?.name, society?.legalMentions, society?.signatoryName,
    tenant?.displayName, tenant?.name, tenant?.firstName, tenant?.lastName, tenant?.companyName]
    .some(containsBankCoordinates) || (Array.isArray(data.lines) && data.lines.some(line => containsBankCoordinates(line?.label)));
}
