import { isValidCalendarDate } from "@/lib/date-parse";

export const sampleClaim = {
  scope: "common", reported: "2027-01-04", visit: "2027-01-06", review: "2027-01-08",
  quote: "2400", invoice: "2250", deductible: "300", received: "1800",
  reportReady: false, proofReady: false,
};

function cents(raw: string) {
  const match = /^(\d{1,9})(?:[,.](\d{1,2}))?$/.exec(raw.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

function validDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && isValidCalendarDate(year, month, date);
}

export function planClaim(input: typeof sampleClaim) {
  const { reported, visit, review, scope } = input;
  if (![reported, visit, review].every(validDay))
    return { error: "Renseignez trois dates valides entre 1900 et 2100." };
  if (visit < reported || review < visit)
    return { error: "Respectez l’ordre signalement, intervention, contrôle." };

  const quote = cents(input.quote);
  const invoice = input.invoice.trim() ? cents(input.invoice) : undefined;
  const deductible = cents(input.deductible);
  const received = cents(input.received);
  if (quote === null || invoice === null || deductible === null || received === null)
    return { error: "Montants positifs ou nuls, neuf chiffres au plus avant la virgule et deux après." };

  const cost = invoice ?? quote;
  if (received > cost)
    return { error: "Indemnité supérieure aux travaux. Vérifier le périmètre indemnisé." };

  const contact = scope === "common" ? "Vérifier le dossier avec le syndic et identifier l’assurance applicable."
    : scope === "private" ? "Vérifier les contrats du locataire et du bailleur."
    : "Identifier la zone touchée et les interlocuteurs avant toute attribution.";
  const pending = [
    ...(scope === "unknown" ? ["zone à qualifier"] : []),
    ...(!input.reportReady ? ["constat à réunir"] : []),
    ...(!input.proofReady ? ["preuve de fin de travaux à réunir"] : []),
    ...(invoice === undefined ? ["facture à rapprocher"] : []),
  ];
  return {
    contact, pending, cost, net: cost - received, deductible,
    difference: invoice === undefined ? null : invoice - quote,
  };
}
