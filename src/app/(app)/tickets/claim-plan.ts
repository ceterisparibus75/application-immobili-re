import { isValidCalendarDate } from "@/lib/date-parse";

export type ClaimDocument = { reference: string; amount: string };
export type ClaimInvoice = ClaimDocument & { credits: ClaimDocument[] };

export const sampleClaim = {
  scope: "common", reported: "2027-01-04", visit: "2027-01-06", review: "2027-01-08",
  quote: "2400", revised: "", finish: "", deductible: "300", received: "1800",
  bills: [
    { reference: "F1", amount: "2250", credits: [] },
    { reference: "F2", amount: "", credits: [] },
  ] as ClaimInvoice[], promised: "0", refused: false, cancelled: false, postponed: false,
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
  const finish = input.finish || visit;
  if (![reported, visit, finish, review].every(validDay))
    return { error: "Vérifier les dates entre 1900 et 2100." };
  if (visit < reported || finish < visit || review < finish)
    return { error: "Respectez l’ordre signalement, intervention, fin prévue, contrôle." };

  const quote = input.cancelled ? undefined : cents(input.revised.trim() || input.quote);
  const promised = cents(input.promised);
  const deductible = cents(input.deductible);
  const received = cents(input.received);
  if (promised === null || quote === null || deductible === null || received === null)
    return { error: "Montants positifs ou nuls, neuf chiffres au plus avant la virgule et deux après." };

  if (input.refused && promised > 0)
    return { error: "Un solde refusé ne peut pas rester promis." };

  const references = new Set<string>();
  const invoices: number[] = [];
  let gross = 0;
  let credits = 0;
  for (const bill of input.bills) {
    if (!bill.amount.trim() && !bill.credits.length) continue;
    for (const item of [bill, ...bill.credits]) {
      const key = item.reference.normalize("NFKC").replace(/\s/g, "").toUpperCase();
      if (!key || references.has(key))
        return { error: "Chaque facture et avoir doit avoir une référence distincte et non vide." };
      references.add(key);
    }
    const amount = cents(bill.amount);
    if (amount === null) return { error: "Vérifier le montant de la facture et ses centimes." };
    let balance = amount;
    for (const credit of bill.credits) {
      const value = cents(credit.amount);
      if (value === null || value === 0 || value > balance)
        return { error: "Saisir un avoir positif dans la limite du solde de sa facture." };
      balance -= value;
    }
    invoices.push(amount);
    gross += amount;
    if (!Number.isSafeInteger(gross)) return { error: "Total des factures trop élevé." };
    credits += amount - balance;
  }
  const cost = invoices.length ? gross - credits : quote;
  if (cost === undefined)
    return { error: "Devis annulé sans facture. Reste à charge indéterminé." };
  if (received > cost)
    return { error: "Indemnité supérieure aux travaux. Vérifier le périmètre indemnisé." };

  const contact = scope === "common" ? "Vérifier le dossier avec le syndic et identifier l’assurance applicable."
    : scope === "private" ? "Vérifier les contrats du locataire et du bailleur."
    : "Identifier la zone touchée et les interlocuteurs avant toute attribution.";
  const pending = [
    ...(scope === "unknown" ? ["zone à qualifier"] : []),
    ...(!input.reportReady ? ["constat à réunir"] : []),
    ...(!input.proofReady ? ["preuve de fin de travaux à réunir"] : []),
    ...(input.postponed ? ["intervention reportée à confirmer"] : []),
    ...(promised > 0 ? ["versement promis à vérifier"] : []),
    ...(!invoices.length ? ["facture à rapprocher"] : []),
  ];
  return {
    gross, credits, invoices, received, promised, contact, pending, cost, net: cost - received, deductible,
    difference: !invoices.length || quote === undefined ? null : cost - quote,
  };
}
