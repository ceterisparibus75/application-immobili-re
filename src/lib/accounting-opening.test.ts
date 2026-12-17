import { describe, expect, it } from "vitest";

import {
  listOpeningResidual,
  openingEntriesCancelOut,
  buildOpeningPlan,
  compareOpeningBalances,
  expectedOpeningBalances,
  formatAccountsWithoutOpeningRule,
  openingRule,
  type OpeningAccountBalance,
} from "./accounting-opening";

const account = (code: string, balanceCents: number, extra: Partial<OpeningAccountBalance> = {}): OpeningAccountBalance => ({
  accountId: code,
  code,
  label: `Compte ${code}`,
  type: code[0],
  balanceCents,
  ...extra,
});

describe("règles de report des à-nouveaux (audit A560 / A561)", () => {
  it("openingRule : critère unique du bilan de gestion, la classe stockée d'un compte numérique n'est pas lue", () => {
    expect(openingRule({ code: "706100", type: "4" })).toBe("RESULTAT");
    expect(openingRule({ code: "615100", type: "6" })).toBe("RESULTAT");
    expect(openingRule({ code: "512000", type: "5" })).toBe("REPORT");
    expect(openingRule({ code: "LOC001", type: "4", collectiveAccountCode: "411000" })).toBe("REPORT");
    // Auxiliaire sans collectif valide : aucune règle, ni la classe stockée ni la nature ne sont lues (scénario G).
    expect(openingRule({ code: "LOC001", type: "6" })).toBeNull();
    expect(openingRule({ code: "LOC001", type: "AUX", accountType: "ACTIF" })).toBeNull();
    expect(openingRule({ code: "LOC001", type: "AUX", accountType: "CHARGE" })).toBeNull();
    expect(openingRule({ code: "LOC001", type: "4", collectiveAccountCode: "512" })).toBe("REPORT");
    expect(openingRule({ code: "LOC001", type: "6", collectiveAccountCode: "abc" })).toBeNull();
    expect(openingRule({ code: "LOC001", type: "AUX" })).toBeNull();
    expect(openingRule({ code: "801000", type: "8" })).toBeNull();
  });

  it("A560 : deux auxiliaires opposés sans règle sont listés, jamais écartés en silence", () => {
    const plan = buildOpeningPlan([
      account("512000", 50000),
      account("101000", -50000),
      account("LOC001", 85000, { type: "AUX" }),
      account("FOU001", -85000, { type: "AUX" }),
    ]);
    expect(plan.withoutRule.map((a) => a.code)).toEqual(["FOU001", "LOC001"]);
    expect(plan.carried.map((a) => a.code)).toEqual(["101000", "512000"]);
    const message = formatAccountsWithoutOpeningRule(plan.withoutRule, 2025);
    expect(message).toContain("LOC001 Compte LOC001 (850,00 € débiteur)");
    expect(message).toContain("FOU001 Compte FOU001 (850,00 € créditeur)");
    expect(message).toContain("Compte collectif");
    expect(message).not.toContain("classe 8 ou 9");
  });

  it("classes 8 et 9 : refusées à la génération, issue pour un exercice déjà clos (décision du 17/12/2026)", () => {
    const plan = buildOpeningPlan([account("801000", 100000), account("809000", -100000)]);
    const message = formatAccountsWithoutOpeningRule(plan.withoutRule, 2025);
    expect(message).toContain("la clôture exige désormais qu'il soit soldé");
    expect(message).toContain("journal « À nouveaux »");
    expect(message).not.toContain("Compte collectif");
  });

  it("A561 : 706100 de classe stockée « 4 » est porté au résultat, pas reporté", () => {
    const plan = buildOpeningPlan([account("512000", 300000), account("706100", -300000, { type: "4" })]);
    expect(plan.carried.map((a) => a.code)).toEqual(["512000"]);
    expect(plan.resultCents).toBe(300000);
    expect([...expectedOpeningBalances(plan).entries()]).toEqual([
      ["512000", { label: "Compte 512000", cents: 300000 }],
      ["120000", { label: "Résultat de l'exercice (bénéfice)", cents: -300000 }],
    ]);
  });

  it("perte reportée sur 129000, ajoutée au solde de clôture du compte s'il en a un", () => {
    const plan = buildOpeningPlan([
      account("512000", -10000),
      account("129000", 5000),
      account("101000", -5000),
      account("615100", 10000),
    ]);
    expect(expectedOpeningBalances(plan).get("129000")?.cents).toBe(15000);
  });

  it("rapprochement compte par compte : compte omis et soldes doublés détectés, bilan équilibré ou non", () => {
    const expected = new Map([
      ["512000", { label: "Banque", cents: 750000 }],
      ["101000", { label: "Capital", cents: -750000 }],
    ]);
    expect(compareOpeningBalances(expected, expected)).toEqual([]);
    const doubled = new Map([
      ["512000", { label: "Banque", cents: 1500000 }],
      ["101000", { label: "Capital", cents: -1500000 }],
    ]);
    expect(compareOpeningBalances(expected, doubled)).toEqual([
      { code: "101000", label: "Capital", expected: -7500, actual: -15000 },
      { code: "512000", label: "Banque", expected: 7500, actual: 15000 },
    ]);
    const extra = new Map([...expected, ["LOC001", { label: "Locataire", cents: 100 }]]);
    expect(compareOpeningBalances(expected, extra)).toEqual([{ code: "LOC001", label: "Locataire", expected: 0, actual: 1 }]);
  });
});

describe("écritures AN existantes neutralisées (décision du 17/12/2026, « Accepter si annulées »)", () => {
  it("acceptées seulement si le solde net est nul au centime sur chaque compte", () => {
    expect(openingEntriesCancelOut([])).toBe(true);
    expect(openingEntriesCancelOut([{ code: "512000", label: "Banque", cents: 0 }])).toBe(true);
    expect(openingEntriesCancelOut([{ code: "512000", label: "Banque", cents: 1 }])).toBe(false);
  });

  it("liste les seuls comptes au solde restant, 10 au plus", () => {
    const residual = Array.from({ length: 12 }, (_, i) => ({ code: `5120${String(i).padStart(2, "0")}`, label: "Banque", cents: i === 0 ? 0 : -100 }));
    const text = listOpeningResidual(residual);
    expect(text).not.toContain("512000");
    expect(text).toMatch(/^512001 Banque \(1,00 € créditeur\)/);
    expect(text).toMatch(/; et 1 autre\(s\)$/);
  });
});
