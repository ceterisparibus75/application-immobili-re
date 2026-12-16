import { describe, expect, it } from "vitest";
import { parseImportAmount } from "./import-amount";

const cents = (raw: unknown) => {
  const r = parseImportAmount(raw);
  return r.status === "ok" ? r.cents : r.status;
};

describe("parseImportAmount — A203 (montant illisible ≠ zéro)", () => {
  it.each([
    ["1 200,50", 120050],
    ["1.200,50", 120050],
    ["1,200.50", 120050],
    ["1200.50", 120050],
    ["1200,5", 120050],
    ["-1 200,50", -120050],
    ["1 200,50 €", 120050],
    ["1 200,50 €", 120050],
    ["−1 200,50", -120050],
    ["(1 200,50)", -120050],
    ["1200,50-", -120050],
    ["+12", 1200],
    ["EUR 12,00", 1200],
    ["1.200.000", 120000000],
    ["0", 0],
    [",5", 50],
    [1200.5, 120050],
  ])("« %s » → %s centimes", (raw, expected) => {
    expect(cents(raw)).toBe(expected);
  });

  it.each(["abc", "12a", "12,345", "1.200", "1,200", "1.20.0", "1,2,3", "€", "--5", 12.345])(
    "« %s » est illisible, jamais zéro",
    (raw) => {
      expect(cents(raw)).toBe("invalid");
    },
  );

  it("cellule vide = vide", () => {
    expect(cents("")).toBe("empty");
    expect(cents("  ")).toBe("empty");
    expect(cents(undefined)).toBe("empty");
  });

  describe("A235 (contre-audit) — signes combinés et symbole monétaire au milieu", () => {
    it.each(["(-125,00)", "(125,00-)", "(+125,00)", "-(125,00)", "(125,00)-", "-125,00-", "+-125", "-+125", "1€25", "1 €25", "12EUR50", "€€125", "125€€", "€125€"])(
      "« %s » est illisible",
      (raw) => {
        expect(cents(raw)).toBe("invalid");
      },
    );

    it.each([
      ["-125,00", -12500],
      ["(125,00)", -12500],
      ["125,00-", -12500],
      ["125,00 €", 12500],
      ["€ 125,00", 12500],
      ["€125,00", 12500],
      ["1 234,56", 123456],
      ["-125,00 €", -12500],
      ["€ -125,00", -12500],
      ["(125,00 €)", -12500],
      ["(€ 125,00)", -12500],
      ["125,00 EUR", 12500],
      ["eur 125", 12500],
    ])("« %s » reste lu → %s centimes", (raw, expected) => {
      expect(cents(raw)).toBe(expected);
    });
  });
});
