export const fields = {
  total: "Dépense du local (€ HT)",
  excluded: "Frais exclus (€ HT)",
  vacant: "Vacance (€ HT)",
  disputed: "Montant contesté (€ HT)",
  share: "Part prévue au bail (%)",
  provisions: "Provisions de la période (€ HT)",
};

export type Amounts = Record<keyof typeof fields, string>;
export type Clause = "pending" | "confirmed" | "owner";

function hundredths(raw: string) {
  const clean = raw.trim().replace(",", ".");
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(clean)) return NaN;
  return Math.round(Number(clean) * 100);
}

/** One unit, one expense, one period with constant allocation. Amounts in cents. */
export function reviewExpense(input: Amounts, clause: Clause, reference: string) {
  const [total, excluded, vacant, disputed, share, provisions] =
    (Object.keys(fields) as (keyof Amounts)[]).map(key => key === "share" && clause === "owner" ? 0 : hundredths(input[key]));
  if (![total, excluded, vacant, disputed, share, provisions].every(Number.isFinite)
    || total === 0 || share > 10000) {
    return { error: "Indiquez une dépense positive, des montants positifs ou nuls et une part de 0 à 100 %, avec deux décimales au maximum." } as const;
  }
  const eligible = total - excluded - vacant - disputed;
  if (eligible < 0) return { error: "Les parts exclues, vacantes et contestées dépassent la dépense." } as const;
  const known = (clause === "confirmed" || clause === "owner") && !!reference.trim();
  // Product is at most 10^15, exactly representable before rounding.
  const tenant = known && clause === "confirmed"
    ? Math.floor((eligible * share + 5_000) / 10_000) : 0;
  const pending = disputed + (known ? 0 : eligible);
  const owner = total - tenant - pending;
  return { tenant, owner, pending, eligible, balance: known && !pending ? tenant - provisions : null, known };
}

export const dossierFields = {
  clause: "Référence de la clause",
  effective: "Date d’effet de la clause",
  amendment: "Référence de l’avenant",
  amended: "Date d’effet de l’avenant",
  expense: "Référence de la dépense",
  incurred: "Date de la dépense",
  proof: "Référence du justificatif",
  first: "Premier local",
  second: "Second local",
  weight: "Clé du premier local (%)",
};
export type Dossier = Record<keyof typeof dossierFields, string> & {proofVersion?:string;clauseVersion?:string};

function validDay(day: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
}

export function splitExpense(input: Omit<Amounts, "provisions">, file: Dossier) {
  if (!file.proof.trim()) return { error: "Justificatif absent. Ventilation suspendue." } as const;
  if (![file.clause, file.amendment, file.expense].every(v => v.trim()))
    return { error: "Reliez la clause, l’avenant et la dépense." } as const;
  if (![file.effective, file.amended, file.incurred].every(validDay)
    || file.effective > file.amended || file.amended > file.incurred)
    return { error: "Vérifiez les dates de la clause, de l’avenant puis de la dépense." } as const;
  const [a, b] = [file.first, file.second].map(v => v.trim().normalize("NFC").toLowerCase());
  if (!a || !b || a === b) return { error: "Indiquez deux locaux distincts." } as const;
  const weight = hundredths(file.weight);
  if (!(weight > 0 && weight < 10000)) return { error: "La clé doit être comprise strictement entre 0 et 100 %." } as const;

  // Appliquer le taux une seule fois sur la base commune, avant la ventilation.
  const result = reviewExpense({ ...input, provisions: "0" }, "confirmed", file.clause);
  if ("error" in result) return { error: result.error } as const;
  const first = Math.floor((result.tenant * weight + 5000) / 10000);
  return { total: result.tenant, first, second: result.tenant - first, secondWeight: 10000 - weight,
    vacant: hundredths(input.vacant), disputed: result.pending, owner: result.owner };
}
