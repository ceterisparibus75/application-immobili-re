import {describe,it,expect} from "vitest";
import {annualTarget,reminderStage,clauseExcerpts,statementCandidate,bankCoverage} from "./charge-assistant";
import {annualCallsWhere} from "@/actions/charge-shared";
import {chargeReviewInput} from "./charge-year";

describe("Assistant annuel",()=>{
  it("utilise les bornes exactes de Paris",()=>{
    const where=annualCallsWhere("s","l",2025);
    expect(where.periodStart.lt.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(where.periodEnd.gte.toISOString()).toBe("2024-12-31T23:00:00.000Z");
    expect(reminderStage(annualTarget(2025),new Date("2026-09-29T22:30Z"))).toBe("Aujourd’hui");
    expect(reminderStage(annualTarget(2025,"2026-09-22"),new Date("2026-09-15T12:00Z"))).toBe("Sous 7 jours");
  });
  it("sépare appels et décomptes",()=>{
    expect(statementCandidate("Appel de fonds 2025",2025)).toBe(false);
    expect(statementCandidate("Décompte 2025 incluant les appels de fonds",2025)).toBe(true);
    expect(statementCandidate("RG_CC_20250101_001.pdf",2025)).toBe(true);
    expect(statementCandidate("RG_CC_20240101_001.pdf",2025)).toBe(false);
    expect(clauseExcerpts("Bail. La taxe foncière restera au bailleur.")[0]).toContain("au bailleur");
    expect(clauseExcerpts(null)).toEqual([]);
  });
  it("un rapprochement proposé ne vaut pas règlement validé",()=>{
    expect(bankCoverage([{amount:20,reconciliations:[{amount:10,isValidated:true},{amount:10,isValidated:false}]}])).toEqual({paid:20,bank:10,complete:false});
    expect(bankCoverage([]).complete).toBe(false);
  });
  it("exige une reprise référencée, sans écart, et une date réelle",()=>{
    const input={leaseId:"l",fiscalYear:2025,version:0,status:"IMPORTED",payment:"PAID",reference:"pièce",note:"vérifié",calledCents:"403,88",adjustmentCents:""};
    expect(chargeReviewInput.parse(input).calledCents).toBe(40388);
    for(const invalid of [{reference:""},{payment:"GAP"},{targetDay:"2026-02-29"},{adjustmentCents:"1"}])expect(chargeReviewInput.safeParse({...input,...invalid}).success).toBe(false);
  });
});
