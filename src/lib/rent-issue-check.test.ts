import { describe, it, expect } from "vitest";
import { expiredProvision, rentIssue } from "./rent-issue-check";
import { provisionInForceOn } from "./lease-state-at";

const date = (d: string) => new Date(d + "T00:00:00Z");
const base = {
  startDate: date("2022-01-01"), paymentFrequency: "TRIMESTRIEL",
  progressiveRent: null, currentRentHT: 2595.2,
  rentRevisions: [{effectiveDate:date("2026-07-01"),previousRentHT:2608.31,newRentHT:2595.2}],
};
const quarter = {periodStart:date("2026-10-01"),periodEnd:date("2026-12-31")};
const january = {periodStart:date("2027-01-01"),periodEnd:date("2027-01-31")};
const rent = (totalHT:number) => ({label:"Loyer du local",totalHT});
const cp = {lotId:"1",label:"Provision sur charges", monthlyAmount:300,startDate:date("2026-01-01"),endDate:date("2026-12-31")};
const next = {...cp,startDate:date("2027-01-01"),endDate:date("2027-12-31")};

describe("Contrôles avant validation et envoi",()=>{
  it("contrôle le trimestre sans multiplier le loyer par trois",()=>{
    for (const amount of [2582.16,2608.31,2863.93])
      expect(rentIssue(base,{...quarter,lines:[rent(amount)]})).toContain("2595.20");
    expect(rentIssue(base,{...quarter,lines:[rent(2595.2)]})).toBeNull();
  });
  it("respecte les parts par titulaire et les périodes partielles",()=>{
    expect(rentIssue({...base,tenantHistories:[{startDate:date("2026-11-10"),endDate:null}]},{...quarter,lines:[rent(500)]})).toBeNull();
    expect(rentIssue({...base,exitDate:date("2026-11-15")},{...quarter,lines:[rent(500)]})).toBeNull();
  });
  it("reconnaît le prorata des deux lignes de janvier",()=>{
    const lease={...base,paymentFrequency:"MENSUEL",currentRentHT:2934.29,
      rentRevisions:[{effectiveDate:date("2027-01-10"),previousRentHT:2904.42,newRentHT:2934.29}]};
    expect(rentIssue(lease,{...january,lines:[rent(843.22),rent(2082.40)]})).toBeNull();
    expect(rentIssue(lease,{...january,lines:[rent(2904.42)]})).toContain("2925.62");
  });
  it("détecte la fin de la provision même si une autre taxe subsiste",()=>{
    expect(expiredProvision({chargeProvisions:[cp,{...next,label:"Taxe"}]},january.periodStart)).toBe(true);
    expect(expiredProvision({chargeProvisions:[cp,next]},january.periodStart)).toBe(false);
  });
  it("une seule provision en vigueur, absence et double comptage bloqués",()=>{
    const lease={...base,paymentFrequency:"MENSUEL",chargeProvisions:[cp,next]};
    const charge={label:"Provision sur charges — janvier",totalHT:300};
    expect([cp,next].filter(p=>provisionInForceOn(p,january.periodStart))).toEqual([next]);
    for (const extras of [[],[charge,charge]])
      expect(rentIssue(lease,{...january,lines:[rent(2595.2),...extras]})).toContain("300.00");
    expect(rentIssue(lease,{...january,lines:[rent(2595.2),charge]})).toBeNull();
  });
});

import { linkedLines } from "./rent-issue-check";
it("reconnaît seulement la ligne du complément qui vise cet appel et ce locataire",()=>{
  const call={...quarter,societyId:"s",tenantId:"t",invoiceNumber:"F-002",lines:[rent(2582.16)]};
  const extra={...call,lines:[{label:"Loyer — complément — F-002",totalHT:13.04},{label:"Loyer — complément — F-003",totalHT:13.04}]};
  const lines=linkedLines(call,[extra,{...extra,tenantId:"autre"},{...extra,societyId:"autre"}]);
  expect(lines).toHaveLength(2);
  expect(rentIssue(base,{...quarter,lines})).toBeNull();
});
it("n’exige pas deux fois la provision complétée en janvier",()=>{
  const call={...january,societyId:"s",tenantId:"t",invoiceNumber:"F-1",lines:[rent(2595.2)]};
  const ext={...call,lines:[{label:"Provision sur charges — janvier — complément F-1",totalHT:300}]};
  const lease={...base,paymentFrequency:"MENSUEL",chargeProvisions:[cp,next]};
  expect(rentIssue(lease,{...call,lines:linkedLines(call,[ext])})).toBeNull();
  expect(rentIssue(lease,{...call,lines:linkedLines(call,[ext,ext])})).toContain("600.00");
});
