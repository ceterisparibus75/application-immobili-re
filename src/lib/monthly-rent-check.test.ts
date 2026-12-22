import { expect, it } from "vitest";
import { checkMonthlyRent } from "./monthly-rent-check";
import { checkRentChain } from "./rent-revision-integrity";
const d = (date:string) => new Date(date+"T00:00:00Z");
const r = { status:"VALIDEE", indexType:"ILC", referenceYear:2025, referenceQuarter:3,
  scheduledDate:d("2026-01-10"), effectiveDate:d("2026-01-10"), previousRentHT:2917.56,
  newRentHT:2904.42, newIndexValue:137.09, formula:null };
it("détecte le même trimestre réutilisé à un an d’écart, y compris si la date change",()=>{
 const second = {...r,previousRentHT:2904.42,newRentHT:2891.34,scheduledDate:d("2027-01-10"),effectiveDate:d("2027-01-10")};
 const input = {currentRentHT:2891.34,revisions:[r,second]};
 expect(checkRentChain(input).map(i=>i.code)).toContain("DUPLICATE_REVISION");
 expect(checkRentChain({...input,revisions:[r,{...second,referenceYear:2026}]})).toEqual([]);
 expect(checkRentChain({...input,revisions:[r,{...second,referenceYear:2026,scheduledDate:r.scheduledDate}]})).toHaveLength(1);
});
it("détecte une seconde baisse ou le maintien du montant précédent",()=>{
 for(const amount of [2891.34,2917.56])
   expect(checkMonthlyRent(d("2026-08-01"),d("2026-08-31"),amount,[r],[])?.code).toBe("RENT_CALL_MISMATCH");
 const sept={...r,effectiveDate:d("2026-09-01"),previousRentHT:774,newRentHT:770.53};
 expect(checkMonthlyRent(d("2026-09-01"),d("2026-09-30"),774,[sept],[])).toBeTruthy();
});
it("respecte les proratas, les avenants et les montants conformes",()=>{
 expect(checkMonthlyRent(d("2026-01-01"),d("2026-01-31"),2917.56,[r],[],true)?.message).toMatch(/prorata.*avoir/);
 expect(checkMonthlyRent(d("2026-01-01"),d("2026-01-31"),2908.23,[r],[])).toBeNull();
 expect(checkMonthlyRent(d("2026-08-01"),d("2026-08-31"),2891.34,[r],[d("2026-06-01")])).toBeNull();
 expect(checkMonthlyRent(d("2026-08-01"),d("2026-08-31"),2904.42,[r],[])).toBeNull();
});
