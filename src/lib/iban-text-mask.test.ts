import { describe, expect, it } from "vitest";
import { hasValidIbanChecksum, maskIbansInJson, maskIbansInText } from "./iban-text-mask";

// IBAN d'exemple valide (clé 76) : FR76 3000 6000 0112 3456 7890 189
const VALID = "FR76 3000 6000 0112 3456 7890 189";

describe("masquage des IBAN dans un texte (revue de sécurité du 20/12/2026)", () => {
  it("vérifie la clé ISO 13616", () => {
    expect(hasValidIbanChecksum(VALID)).toBe(true);
    expect(hasValidIbanChecksum("FR77 3000 6000 0112 3456 7890 189")).toBe(false);
  });

  it("masque un IBAN espacé ou compact, en gardant 4 premiers et 4 derniers caractères", () => {
    expect(maskIbansInText(`Virement sur ${VALID} merci`)).toBe("Virement sur FR76 •••• 0189 merci");
    expect(maskIbansInText("RIB:FR7630006000011234567890189.")).toBe("RIB:FR76 •••• 0189.");
  });

  it("laisse une référence à la clé fausse, sauf après le mot IBAN", () => {
    expect(maskIbansInText("Réf FR77 3000 6000 0112 3456 7890 189")).toBe("Réf FR77 3000 6000 0112 3456 7890 189");
    expect(maskIbansInText("IBAN : FR77 3000 6000 0112 3456 7890 189")).toBe("IBAN : FR77 •••• 0189");
  });

  it("IBAN coupé sur deux lignes, en minuscules ou séparé par des tirets (relecture du 20/12/2026)", () => {
    expect(maskIbansInText("Compte : FR76 3000 6000\n0112 3456 7890 189 fin")).toBe("Compte : FR76 •••• 0189 fin");
    expect(maskIbansInText("fr76 3000 6000 0112 3456 7890 189")).toBe("FR76 •••• 0189");
    expect(maskIbansInText("FR76-3000-6000-0112-3456-7890-189.")).toBe("FR76 •••• 0189.");
  });

  it("longueur du pays : le mot suivant n'est jamais avalé", () => {
    expect(maskIbansInText("RIB : ES91 2100 0418 4502 0005 1332 BIC CAIXESBBXXX")).toBe("RIB : ES91 •••• 1332 BIC CAIXESBBXXX");
    expect(maskIbansInText("BE68 5390 0754 7034 SUITE")).toBe("BE68 •••• 7034 SUITE");
  });

  it("un numéro de TVA intracommunautaire n'est pas masqué", () => {
    expect(maskIbansInText("TVA FR40303265045")).toBe("TVA FR40303265045");
  });

  it("ne touche ni au texte ordinaire ni aux valeurs vides", () => {
    expect(maskIbansInText("Loyer 1 200 € au 01/01/2027")).toBe("Loyer 1 200 € au 01/01/2027");
    expect(maskIbansInText(null)).toBeNull();
    expect(maskIbansInText("")).toBe("");
  });

  it("masque toutes les chaînes d'une valeur JSON", () => {
    expect(maskIbansInJson({ banque: { iban: VALID }, liste: [VALID, 3], n: 1 })).toEqual({
      banque: { iban: "FR76 •••• 0189" },
      liste: ["FR76 •••• 0189", 3],
      n: 1,
    });
  });
});

it.each(["/", "_", " / _ ", "…"])("masque et refuse les coordonnées séparées par %s", async sep => {
  const { containsBankCoordinates } = await import("./bank-coordinates-detection");
  const input = VALID.replaceAll(" ", sep);
  expect(hasValidIbanChecksum(input)).toBe(true);
  expect(maskIbansInText(input)).toBe(maskIbansInText(VALID));
  expect(containsBankCoordinates(input)).toBe(true);
});
