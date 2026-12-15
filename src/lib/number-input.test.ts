import { describe, it, expect } from "vitest";
import {
  checkNumberField,
  checkNumberFields,
  formatNumberBound,
  normalizeNumberInput,
  numberOr,
  numberOrNull,
  parseNumberInput,
} from "./number-input";

describe("parseNumberInput", () => {
  it("renvoie null pour un champ vide", () => {
    expect(parseNumberInput("")).toBeNull();
    expect(parseNumberInput("   ")).toBeNull();
  });

  it("accepte la virgule décimale et les espaces", () => {
    expect(parseNumberInput("12,5")).toBe(12.5);
    expect(parseNumberInput("1 250,75")).toBe(1250.75);
    expect(normalizeNumberInput(" 3 000,1 ")).toBe("3000.1");
  });

  it("renvoie NaN pour une saisie non numérique", () => {
    expect(parseNumberInput("12a")).toBeNaN();
    expect(parseNumberInput("1,2,3")).toBeNaN();
  });

  it("laisse passer un nombre déjà converti", () => {
    expect(parseNumberInput(4)).toBe(4);
  });
});

describe("checkNumberField", () => {
  it("signale un champ obligatoire vide", () => {
    expect(checkNumberField({ id: "d", label: "Durée", value: "", required: true })).toEqual({
      id: "d",
      message: "Durée : champ obligatoire.",
    });
  });

  it("accepte un champ facultatif vide", () => {
    expect(checkNumberField({ id: "d", label: "Durée", value: "" })).toBeNull();
  });

  it("refuse un décimal quand un entier est attendu", () => {
    expect(checkNumberField({ id: "d", label: "Durée", value: "12,5", integer: true })?.message).toBe(
      "Durée : saisissez un nombre entier."
    );
  });

  it("contrôle les bornes", () => {
    expect(checkNumberField({ id: "d", label: "Durée", value: "0", min: 1 })?.message).toContain("au moins 1");
    expect(checkNumberField({ id: "t", label: "TVA", value: "120", max: 100 })?.message).toContain("au plus 100");
  });

  it("affiche les bornes au format français", () => {
    expect(checkNumberField({ id: "p", label: "Prix", value: "0", min: 0.01 })?.message).toBe(
      "Prix : la valeur doit être au moins 0,01."
    );
    expect(checkNumberField({ id: "t", label: "Taux", value: "120", max: 99.99 })?.message).toBe(
      "Taux : la valeur doit être au plus 99,99."
    );
    expect(checkNumberField({ id: "m", label: "Montant", value: "2000000", max: 1_500_000 })?.message).toBe(
      "Montant : la valeur doit être au plus 1\u202f500\u202f000."
    );
    expect(checkNumberField({ id: "a", label: "Année", value: "1700", min: 1800 })?.message).toBe(
      "Année : la valeur doit être au moins 1800."
    );
  });

  it("formatNumberBound : virgule décimale, milliers à partir de 10 000", () => {
    expect(formatNumberBound(0.01)).toBe("0,01");
    expect(formatNumberBound(-0.5)).toBe("-0,5");
    expect(formatNumberBound(9999)).toBe("9999");
    expect(formatNumberBound(12500.5)).toBe("12\u202f500,5");
  });

  it("renvoie la première erreur d'une liste", () => {
    expect(
      checkNumberFields([
        { id: "a", label: "A", value: "1" },
        { id: "b", label: "B", value: "x" },
        { id: "c", label: "C", value: "", required: true },
      ])?.id
    ).toBe("b");
  });
});

describe("numberOr / numberOrNull", () => {
  it("convertit à l'envoi", () => {
    expect(numberOr("", 12)).toBe(12);
    expect(numberOr("24", 12)).toBe(24);
    expect(numberOrNull("")).toBeNull();
    expect(numberOrNull("2,5")).toBe(2.5);
  });
});
