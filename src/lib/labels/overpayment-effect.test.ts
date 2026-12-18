import { describe, expect, it } from "vitest";

import { describeOverpaymentRefusals, formatOverpaymentRefusals, isOverpaymentConfirmable } from "@/lib/labels/overpayment-effect";

describe("motifs du nettoyage des trop-perçus : messages", () => {
  it("une ligne redevenue doublon reste supprimable par la sélection ordinaire", () => {
    expect(describeOverpaymentRefusals({ DOUBLON: 1 })).toEqual([
      "1 ligne écartée : 1 doublon, qui reste supprimable par la sélection ordinaire",
    ]);
  });

  it("sépare les lignes à confirmer et les lignes devenues non supprimables, sans parenthèses", () => {
    const parts = describeOverpaymentRefusals({ SANS_EFFET: 2, VIREMENT_INTROUVABLE: 1, RESTE_REVENDIQUE: 1, CREDIT_REEL: 2, AUTRE_LOCATAIRE: 1 });
    expect(parts).toEqual([
      "2 lignes écartées : 2 lignes sans effet, qui restent supprimables par la sélection ordinaire",
      "2 lignes écartées : 1 virement introuvable, 1 reste revendiqué, qui restent supprimables par la confirmation spécifique de leur motif",
      "3 lignes écartées, devenues non supprimables : 2 crédits réels, 1 crédit désigné",
    ]);
    for (const part of parts) expect(part).not.toMatch(/[()]/);
  });

  it("aucun refus : aucun message", () => {
    expect(describeOverpaymentRefusals({})).toEqual([]);
    expect(formatOverpaymentRefusals({ DOUBLON: 0 })).toBe("");
  });

  it("le reste revendiqué se confirme comme un motif à part ; crédit réel et désigné jamais", () => {
    expect(isOverpaymentConfirmable("RESTE_REVENDIQUE")).toBe(true);
    expect(isOverpaymentConfirmable("CREDIT_REEL")).toBe(false);
    expect(isOverpaymentConfirmable("AUTRE_LOCATAIRE")).toBe(false);
  });
});
