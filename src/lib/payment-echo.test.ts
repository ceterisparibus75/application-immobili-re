import { describe, expect, it } from "vitest";

import { echoReferences, isEchoPayment, isVirementMethod } from "@/lib/payment-echo";

describe("écho d'un virement : règle de la liste", () => {
  it("un paiement « virement » de même référence qu'un virement compté est un écho", () => {
    const refs = echoReferences([" REF1 ", null, "", undefined, "REF2"]);
    expect([...refs]).toEqual(["REF1", "REF2"]);
    expect(isEchoPayment({ reference: "REF1 ", virement: isVirementMethod("Virement") }, refs)).toBe(true);
  });

  it("chèque, référence absente ou autre référence : jamais un écho", () => {
    const refs = echoReferences(["REF1"]);
    expect(isEchoPayment({ reference: "REF1", virement: isVirementMethod("Chèque") }, refs)).toBe(false);
    expect(isEchoPayment({ reference: null, virement: true }, refs)).toBe(false);
    expect(isEchoPayment({ reference: "REF9", virement: true }, refs)).toBe(false);
  });
});
