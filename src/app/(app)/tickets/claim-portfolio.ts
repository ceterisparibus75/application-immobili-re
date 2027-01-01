import { cents, type ClaimInvoice } from "./claim-plan";

type Row = {
  name: string;
  claim: { bills: ClaimInvoice[] };
  estimate: boolean;
  cost: number;
  promised: number;
  net: number;
};

const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();

// Uniquement sur les calculs déjà validés et ajoutés au tableau temporaire.
export function reviewPortfolio(rows: Row[]) {
  let estimates = 0, invoiced = 0, projected = 0;
  let gross = 0, credits = 0;
  const cancelled: string[] = [];
  const excess: { name: string; amount: number }[] = [];
  const groups = new Map<string, { reason: string; files: Set<string>; refs: Set<string>; details: string[] }>();
  for (const row of rows) {
    if (row.estimate) estimates += row.cost;
    else invoiced += row.cost;
    // Un excédent sur un dossier ne peut pas financer un autre sinistre.
    projected += Math.max(0, row.net - row.promised);
    if (row.promised > row.net) excess.push({ name: row.name, amount: row.promised - row.net });
    for (const bill of row.claim.bills) {
      const supplier = normalize(bill.supplier ?? "");
      const amount = cents(bill.amount);
      if (row.estimate || !amount) continue;
      const creditTotal = bill.credits.reduce((sum, item) => sum + (cents(item.amount) ?? 0), 0);
      gross += amount;
      credits += creditTotal;
      if (amount === creditTotal) cancelled.push(row.name + " · " + bill.reference);
      if (!supplier) continue;
      const ref = normalize(bill.reference).replace(/\s/g, "");
      function add(reason: string, value: string, detail = bill.reference) {
        const key = JSON.stringify([supplier, reason, value]);
        const group = groups.get(key) ?? { reason, files: new Set<string>(), refs: new Set<string>(), details: [] as string[] };
        group.files.add(row.name);
        group.refs.add(ref);
        group.details.push(row.name + " (" + detail + ")");
        groups.set(key, group);
      }
      for (const note of bill.credits) {
        const key = normalize(note.reference).replace(/\s/g, "");
        if (key && cents(note.amount)) add("Avoir de même référence", key, bill.reference + " · avoir " + note.reference);
      }
      add("Même référence", ref);
      if (bill.issued) add("Même date et même montant brut", bill.issued + "/" + amount);
    }
  }
  const alerts = Array.from(groups, ([key, group]) => ({ key, ...group }))
    .filter(group => group.files.size > 1 && (group.reason !== "Même date et même montant brut" || group.refs.size > 1));
  const reconciliation = Number.isSafeInteger(gross) && Number.isSafeInteger(credits) ? { gross, credits } : null;
  return { reconciliation, cancelled, estimates, invoiced, projected, excess, alerts };
}

// Les promesses validées sont plafonnées à neuf chiffres avant la virgule.
// Le produit par un pourcentage entier de 0 à 100 reste exact en centimes.
export function projectPayments(rows: { key: string; due: string; promised: number; net: number }[],
  until: string, rate: number, excluded: string) {
  let covered = 0, remaining = 0;
  for (const row of rows) {
    const eligible = row.key !== excluded && (!until || (row.due && row.due <= until));
    const payment = eligible ? Math.min(row.net, Math.round(row.promised * rate / 100)) : 0;
    covered += payment;
    remaining += row.net - payment;
  }
  return { covered, remaining };
}
