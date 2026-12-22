import { describe, expect, it } from "vitest";

import { annualStatementsCsvFilename, annualStatementsToCsv } from "./annual-statements-export";
import type { AnnualStatements } from "@/actions/annual-statements";

const statements: AnnualStatements = {
  fiscalYear: {
    id: "fy-2025",
    year: 2025,
    startDate: new Date("2025-01-01T00:00:00.000Z"),
    endDate: new Date("2025-12-31T00:00:00.000Z"),
  },
  balanceSheet: {
    assets: [
      { accountId: "a1", code: "512000", label: "Banque", amount: 1234.5 },
      { accountId: "a2", code: "411000", label: "Client; test", amount: 99.99 },
    ],
    liabilities: [{ accountId: "p1", code: "120000", label: "Résultat \"bénéfice\"", amount: 500 }],
    totalGrossAssets: 1334.49,
    totalDepreciation: 0,
    totalAssets: 1334.49,
    totalLiabilities: 500,
    result: 500,
    balanced: false,
    gap: 834.49,
    unclassified: [],
    abnormalContraAccounts: [],
    openingCheck: { status: "NON_CONTROLE" as const, previousYear: null, discrepancies: [] },
  },
  incomeStatement: {
    charges: [{ accountId: "c1", code: "606000", label: "Charges", amount: 250 }],
    products: [{ accountId: "r1", code: "706000", label: "Loyers", amount: 750 }],
    totalCharges: 250,
    totalProducts: 750,
    result: 500,
  },
};

describe("annualStatementsToCsv", () => {
  it("neutralise les formules en préservant les montants négatifs", () => {
    const data = structuredClone(statements);
    data.incomeStatement.charges[0] = { accountId: "c", code: "606", label: "=1+2", amount: -12.5 };
    expect(annualStatementsToCsv(data)).toContain(";606;'=1+2;-12,50");
  });

  it("exporte les états annuels au format CSV français", () => {
    const csv = annualStatementsToCsv(statements);

    expect(csv).toContain("Exercice;2025");
    expect(csv).toContain("Nature;Bilan de gestion et résultat simplifié");
    expect(csv).toContain("Usage;Document de pilotage interne hors liasse fiscale");
    expect(csv).toContain("Période;2025-01-01 au 2025-12-31");
    expect(csv).toContain("Section;Compte;Intitulé;Montant;Brut;Amortissements et dépréciations");
    expect(csv).toContain("Actif;512000;Banque;1234,50");
    expect(csv).toContain("Actif;411000;\"Client; test\";99,99");
    expect(csv).toContain("Passif;120000;\"Résultat \"\"bénéfice\"\"\";500,00");
    expect(csv).toContain("Résultat;RESULTAT;Résultat de l'exercice;500,00");
    expect(csv).toContain("Contrôle;ECART;Écart actif − passif;834,49");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("A389/A390 : actif en brut, amortissements et net, compte non rattaché signalé", () => {
    const csv = annualStatementsToCsv({
      ...statements,
      balanceSheet: {
        assets: [
          { accountId: "i", code: "213100", label: "Immeuble", amount: 90000, gross: 100000, depreciation: 10000, depreciationAccounts: ["281310"] },
          { accountId: "x", code: "LOC001", label: "Client locataire", amount: 850, gross: 850, depreciation: 0 },
        ],
        liabilities: [{ accountId: "c", code: "101000", label: "Capital", amount: 90850 }],
        totalGrossAssets: 100850,
        totalDepreciation: 10000,
        totalAssets: 90850,
        totalLiabilities: 90850,
        result: 0,
        balanced: true,
        gap: 0,
        unclassified: [
          { accountId: "x", code: "LOC001", label: "Client locataire", balance: 850, side: "ACTIF" },
          { accountId: "y", code: "FOU-EDF", label: "EDF", balance: -120.5, side: "PASSIF" },
        ],
        abnormalContraAccounts: [{ accountId: "z", code: "281320", label: "Amortissements commerciaux", debitBalance: 40 }],
        openingCheck: {
          status: "ECARTS",
          previousYear: 2025,
          discrepancies: [{ code: "LOC001", label: "Client locataire", expected: 850, actual: 0 }],
        },
      },
    });

    expect(csv).toContain("Actif;213100;Immeuble;90000,00;100000,00;10000,00");
    // A560 : écart de reprise compte par compte reporté dans le fichier.
    expect(csv).toContain("Avertissement;LOC001;Client locataire : à-nouveau 0,00 pour un solde de clôture 2025 de 850,00 (débit − crédit);-850,00");
    expect(csv).toContain("Actif;TOTAL;Total actif;90850,00;100850,00;10000,00");
    expect(csv).not.toContain("Passif;281310");
    expect(csv).toContain("Avertissement;LOC001;Client locataire : compte auxiliaire sans compte collectif, solde débiteur présenté à l’actif;850,00");
    // m2 : valeur absolue, sens dans l'intitulé.
    expect(csv).toContain("Avertissement;FOU-EDF;EDF : compte auxiliaire sans compte collectif, solde créditeur présenté au passif;120,50");
    expect(csv).not.toContain("-120,50");
    // m3 : correcteur au solde débiteur signalé.
    expect(csv).toContain("Avertissement;281320;Amortissements commerciaux : amortissement ou dépréciation au solde débiteur (net supérieur au brut), à vérifier;40,00");
    expect(csv).toContain("Contrôle;EQUILIBRE;Actif et passif égaux au centime;0,00");
  });
});

describe("annualStatementsCsvFilename", () => {
  it("nomme le fichier avec l'exercice", () => {
    expect(annualStatementsCsvFilename(statements)).toBe("bilan-gestion-2025.csv");
  });
});
