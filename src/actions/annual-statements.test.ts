import { describe, expect, it } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { getAnnualStatements } from "./annual-statements";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";

describe("getAnnualStatements", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();

    const result = await getAnnualStatements(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
  });

  it("calcule bilan et compte de résultat simplifiés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      year: 2026,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
    } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 0, account: { id: "bank", code: "512000", label: "Banque", type: "5" } },
      { debit: 0, credit: 1000, account: { id: "capital", code: "101000", label: "Capital", type: "1" } },
      { debit: 300, credit: 0, account: { id: "charges", code: "615100", label: "Entretien", type: "6" } },
      { debit: 0, credit: 500, account: { id: "products", code: "706100", label: "Loyers", type: "7" } },
    ] as never);

    const result = await getAnnualStatements(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(true);
    expect(result.data?.incomeStatement).toMatchObject({
      totalCharges: 300,
      totalProducts: 500,
      result: 200,
    });
    expect(result.data?.balanceSheet.assets).toEqual([
      expect.objectContaining({ code: "512000", amount: 1000 }),
    ]);
    expect(result.data?.balanceSheet.liabilities).toEqual([
      expect.objectContaining({ code: "101000", amount: 1000 }),
      expect.objectContaining({ code: "120000", amount: 200 }),
    ]);
    expect(result.data?.balanceSheet.balanced).toBe(false);
  });

  it("retourne une erreur si l'exercice est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await getAnnualStatements(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result).toEqual({ success: false, error: "Exercice introuvable" });
  });
});

// Audit du 16/12/2026, A389 à A392 : scénarios du rapport inversés.
describe("getAnnualStatements — audit A389 à A392", () => {
  const fiscalYear = {
    id: FISCAL_YEAR_ID,
    year: 2026,
    startDate: new Date("2026-01-01"),
    endDate: new Date("2026-12-31"),
  };
  const account = (
    code: string,
    type = /^\d/.test(code) ? code[0] : "AUX",
    accountType: string | null = null,
    collectiveAccountCode: string | null = null
  ) => ({
    id: code,
    code,
    label: `Compte ${code}`,
    type,
    accountType,
    collectiveAccountCode,
  });
  const line = (code: string, balance: number, type?: string, accountType?: string | null, collective?: string | null) => ({
    debit: Math.max(balance, 0),
    credit: Math.max(-balance, 0),
    account: account(code, type, accountType, collective ?? null),
  });

  async function run(lines: ReturnType<typeof line>[]) {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(fiscalYear as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(lines as never);
    const result = await getAnnualStatements(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(true);
    return result.data!;
  }

  it("A389 : amortissements de l'immeuble déduits de l'actif brut, rien au passif", async () => {
    const data = await run([
      line("213100", 100000),
      line("101000", -100000),
      line("681100", 10000),
      line("281310", -10000),
      line("512000", 15000),
      line("706100", -15000),
    ]);

    expect(data.incomeStatement.result).toBe(5000);
    expect(data.balanceSheet.assets).toEqual([
      expect.objectContaining({ code: "213100", gross: 100000, depreciation: 10000, amount: 90000, depreciationAccounts: ["281310"] }),
      expect.objectContaining({ code: "512000", gross: 15000, depreciation: 0, amount: 15000 }),
    ]);
    expect(data.balanceSheet.liabilities.map((l) => l.code)).toEqual(["101000", "120000"]);
    expect(data.balanceSheet).toMatchObject({
      totalGrossAssets: 115000,
      totalDepreciation: 10000,
      totalAssets: 105000,
      totalLiabilities: 105000,
      balanced: true,
      gap: 0,
    });
  });

  it("A389 : correcteur sans immobilisation unique présenté sur sa ligne, en négatif à l'actif", async () => {
    const data = await run([line("491000", -200), line("681700", 200)]);

    expect(data.balanceSheet.assets).toEqual([
      expect.objectContaining({ code: "491000", gross: 0, depreciation: 200, amount: -200 }),
      expect.objectContaining({ code: "129000", amount: 200 }),
    ]);
    expect(data.balanceSheet.liabilities).toEqual([]);
    expect(data.balanceSheet.balanced).toBe(true);
  });

  it("m1 : amortissement réparti au prorata du brut de plusieurs sous-comptes, total exact au centime", async () => {
    const data = await run([
      line("213100", 66666.67),
      line("213110", 33333.33),
      line("281310", -10000.01),
      line("101000", -89999.99),
    ]);

    const [a, b] = data.balanceSheet.assets;
    expect(a).toMatchObject({ code: "213100", gross: 66666.67, depreciationAccounts: ["281310"] });
    expect(b).toMatchObject({ code: "213110", gross: 33333.33, depreciationAccounts: ["281310"] });
    expect(Math.round(((a.depreciation ?? 0) + (b.depreciation ?? 0)) * 100)).toBe(1000001);
    expect(a.depreciation).toBe(6666.67);
    expect(b.depreciation).toBe(3333.34);
    expect(data.balanceSheet).toMatchObject({
      totalGrossAssets: 100000,
      totalDepreciation: 10000.01,
      totalAssets: 89999.99,
      balanced: true,
      abnormalContraAccounts: [],
    });
  });

  it("m3 : correcteur au solde débiteur signalé", async () => {
    const data = await run([line("213100", 1000), line("281310", 50), line("101000", -1050)]);

    expect(data.balanceSheet.abnormalContraAccounts).toEqual([
      expect.objectContaining({ code: "281310", debitBalance: 50 }),
    ]);
    expect(data.balanceSheet.assets).toEqual([
      expect.objectContaining({ code: "213100", gross: 1000, depreciation: -50, amount: 1050 }),
    ]);
    expect(data.balanceSheet.balanced).toBe(true);
  });

  it("A390 : compte auxiliaire importé conservé, signalé, et bilan équilibré", async () => {
    const data = await run([line("LOC001", 850), line("706100", -850)]);

    expect(data.balanceSheet.assets).toEqual([expect.objectContaining({ code: "LOC001", amount: 850 })]);
    expect(data.balanceSheet.unclassified).toEqual([
      expect.objectContaining({ code: "LOC001", balance: 850, side: "ACTIF" }),
    ]);
    expect(data.balanceSheet).toMatchObject({ totalAssets: 850, totalLiabilities: 850, balanced: true });
  });

  it("A390 : un compte auxiliaire dont la classe est renseignée n'est plus signalé", async () => {
    const data = await run([line("LOC001", 850, "4"), line("FOUR01", -850, "AUX", "PASSIF")]);

    expect(data.balanceSheet.unclassified).toEqual([]);
    expect(data.balanceSheet.assets).toEqual([expect.objectContaining({ code: "LOC001", amount: 850 })]);
    expect(data.balanceSheet.liabilities).toEqual([
      expect.objectContaining({ code: "FOUR01", amount: 850 }),
      expect.objectContaining({ code: "120000", amount: 0 }),
    ]);
  });

  it("A390 (décision du 16/12/2026) : un auxiliaire prend la classe de son collectif, sans avertissement", async () => {
    // LOC001 importé avec la classe devinée « 6 » : le collectif 411000 l'emporte.
    const data = await run([
      line("LOC001", 850, "6", null, "411000"),
      line("FOU-EDF", -300, "AUX", null, "401000"),
      line("706100", -550),
    ]);

    expect(data.balanceSheet.unclassified).toEqual([]);
    expect(data.incomeStatement.charges).toEqual([]);
    expect(data.balanceSheet.assets).toEqual([
      expect.objectContaining({ code: "LOC001", amount: 850, collectiveAccountCode: "411000" }),
    ]);
    expect(data.balanceSheet.liabilities).toEqual([
      expect.objectContaining({ code: "FOU-EDF", amount: 300, collectiveAccountCode: "401000" }),
      expect.objectContaining({ code: "120000", amount: 550 }),
    ]);
    expect(data.balanceSheet.balanced).toBe(true);
  });

  it("A390 : collectif invalide ignoré, repli selon le solde avec avertissement", async () => {
    const data = await run([line("LOC001", 850, "AUX", null, "706100"), line("706100", -850)]);

    expect(data.balanceSheet.unclassified).toEqual([expect.objectContaining({ code: "LOC001", side: "ACTIF" })]);
  });

  it("A390 : total de la balance = total du bilan, résultat compris", async () => {
    const lines = [line("LOC001", 850), line("706100", -850), line("213100", 1000), line("281310", -100), line("101000", -900)];
    const data = await run(lines);
    const balanceCents = lines.reduce((total, l) => total + Math.round(l.debit * 100) - Math.round(l.credit * 100), 0);

    expect(balanceCents).toBe(0);
    expect(data.balanceSheet.totalAssets).toBe(data.balanceSheet.totalLiabilities);
    expect(data.balanceSheet.totalAssets).toBe(900 + 850);
  });

  it("A392 : le centime du 758000 est conservé et le bilan est équilibré au centime", async () => {
    const data = await run([line("512000", 10.01), line("706100", -10), line("758000", -0.01)]);

    expect(data.incomeStatement.products).toEqual([
      expect.objectContaining({ code: "706100", amount: 10 }),
      expect.objectContaining({ code: "758000", amount: 0.01 }),
    ]);
    expect(data.incomeStatement.result).toBe(10.01);
    expect(data.balanceSheet).toMatchObject({ totalAssets: 10.01, totalLiabilities: 10.01, balanced: true });
  });

  it("A392 : un écart d'un centime n'est plus déclaré équilibré", async () => {
    const data = await run([line("512000", 10.01), line("101000", -10)]);

    expect(data.balanceSheet).toMatchObject({ totalAssets: 10.01, totalLiabilities: 10, balanced: false, gap: 0.01 });
  });

  it("A392 : sommes de centimes flottants agrégées sans dérive", async () => {
    const lines = Array.from({ length: 10 }, () => line("512000", 0.1));
    const data = await run([...lines, line("706100", -1)]);

    expect(data.balanceSheet.totalAssets).toBe(1);
    expect(data.incomeStatement.result).toBe(1);
    expect(data.balanceSheet.balanced).toBe(true);
  });
});
