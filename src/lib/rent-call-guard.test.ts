import { describe, it, expect } from "vitest";
import {
  findBlockingRentCall,
  isActiveRentCall,
  isNeutralizedByCreditNotes,
  rentCallDuplicateMessage,
  rentCallGuardWhere,
} from "./rent-call-guard";

const base = {
  id: "a1",
  invoiceNumber: "FAC-1",
  status: "ENVOYEE",
  totalTTC: 800,
  leaseId: "l1",
  periodStart: new Date("2026-05-01"),
  periodEnd: new Date("2026-05-31"),
  creditNotes: [] as Array<{ totalTTC: number; status: string; invoiceType: string }>,
};
const period = { periodStart: new Date("2026-05-01"), periodEnd: new Date("2026-05-31") };

describe("garde des appels de loyer", () => {
  it("un appel neutralisé par un avoir total ne compte plus", () => {
    const neutralise = { ...base, status: "PAYE", creditNotes: [{ totalTTC: -800, status: "PAYE", invoiceType: "AVOIR" }] };
    expect(isNeutralizedByCreditNotes(neutralise)).toBe(true);
    expect(isActiveRentCall(neutralise)).toBe(false);
    expect(findBlockingRentCall([neutralise], period, "exact")).toBeNull();
  });

  it("un avoir partiel, brouillon ou annulé ne neutralise pas", () => {
    for (const cn of [
      { totalTTC: -300, status: "VALIDEE", invoiceType: "AVOIR" },
      { totalTTC: -800, status: "BROUILLON", invoiceType: "AVOIR" },
      { totalTTC: -800, status: "ANNULEE", invoiceType: "AVOIR" },
    ]) {
      expect(findBlockingRentCall([{ ...base, creditNotes: [cn] }], period, "exact")?.id).toBe("a1");
    }
  });

  it("un appel annulé ne bloque pas", () => {
    expect(findBlockingRentCall([{ ...base, status: "ANNULEE" }], period, "contained")).toBeNull();
  });

  it("mode exact : même début et même fin ; mode inclus : appel proratisé dans le cycle", () => {
    const prorata = { ...base, periodStart: new Date("2026-05-10") };
    expect(findBlockingRentCall([prorata], period, "exact")).toBeNull();
    expect(findBlockingRentCall([prorata], period, "contained")?.id).toBe("a1");
  });

  it("ignore l'appel lui-même et les autres baux", () => {
    expect(findBlockingRentCall([base], { ...period, excludeId: "a1" }, "exact")).toBeNull();
    expect(findBlockingRentCall([base], { ...period, leaseId: "l2" }, "exact")).toBeNull();
  });

  it("message de refus avec numéro et statut", () => {
    expect(rentCallDuplicateMessage(base)).toContain("n° FAC-1, envoyé");
    expect(rentCallDuplicateMessage({ invoiceNumber: null, status: "BROUILLON" })).toContain("brouillon sans numéro");
  });

  it("filtre : société obligatoire, annulés exclus (et brouillons en mode émis)", () => {
    const range = { from: new Date("2026-05-01"), to: new Date("2026-05-31") };
    expect(() => rentCallGuardWhere("", "l1", range)).toThrow(/société obligatoire/);
    expect(rentCallGuardWhere("s1", "l1", range)).toMatchObject({ societyId: "s1", leaseId: "l1", invoiceType: "APPEL_LOYER", status: { notIn: ["ANNULEE"] } });
    expect(rentCallGuardWhere("s1", ["l1"], range, { emittedOnly: true })).toMatchObject({ leaseId: { in: ["l1"] }, status: { notIn: ["BROUILLON", "ANNULEE"] } });
  });
});
