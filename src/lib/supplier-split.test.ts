import { describe, it, expect } from "vitest";
import { matchesSearch, parseSupplement, splitBalance, supplierEntry } from "./supplier-split";

describe("Ventilation d’un débit fournisseur", () => {
  const extras = [{ label: "Régularisation N-2", amount: "11,74" }, { label: "Régularisation N-1", amount: "495.22" }];
  it("explique exactement un virement avec deux régularisations", () => {
    expect(splitBalance(-3009.62,[2502.66],extras)).toEqual({ billed:250266, added:50696, remaining:0, valid:true });
    expect(splitBalance(-3009.61,[2502.66],extras).valid).toBe(false);
    expect(splitBalance(-3009.63,[2502.66],extras).valid).toBe(false);
  });
  it("additionne des factures en centimes et refuse un crédit ou une ligne sans motif", () => {
    expect(splitBalance(-0.3,[0.1,0.2],[]).valid).toBe(true);
    expect(splitBalance(0.3,[0.1,0.2],[]).valid).toBe(false);
    expect(splitBalance(-1,[0.5],[{label:" ",amount:"0,5"}]).valid).toBe(false);
    expect(splitBalance(-506.96,[],extras).valid).toBe(false);
  });
  it.each(["-1","1.234","0","2e3","NaN","1,5.0","", "Infinity"])("refuse %s", value => expect(parseSupplement(value)).toBe(0));
  it("vérifie la banque, le sens et l’équilibre", () => {
    const bank = { account:{code:"512100",label:"Banque"}, debit:0,credit:10 };
    const supplier = { account:{code:"401100",label:"Syndic"}, debit:10,credit:0 };
    expect(supplierEntry([bank,supplier])?.cents).toBe(1000);
    expect(supplierEntry([bank,{...supplier,debit:9.99}])).toBeNull();
    expect(supplierEntry([bank,bank])).toBeNull();
    expect(supplierEntry([supplier,bank,supplier])).toBeNull();
  });
  it("recherche en notation française et sans accents", () => {
    expect(matchesSearch("3 009,62",[],-3009.62)).toBe(true);
    expect(matchesSearch("regul",["Régularisation"],0)).toBe(true);
  });
});
