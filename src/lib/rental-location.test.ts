import {describe,it,expect} from "vitest";
import {rentalLocation} from "./rental-location";
export function source(avoir=false) {
 const base={tenantId:"T",societyId:"A",leaseId:"L",buildingId:"B",invoiceType:"APPEL_LOYER",issueDate:new Date("2026-09-01")};
 const building={id:"B",societyId:"A",country:"France",postalCode:"69002",city:"Lyon",addressLine1:"17 rue du Test",addressLine2:"",updatedAt:new Date("2025-01-01")};
 return {...base,invoiceType:avoir?"AVOIR":"APPEL_LOYER",issueDate:new Date("2026-10-01"),creditNoteFor:avoir?base:null,
 lease:{id:"L",lotId:"1",tenantId:"T",societyId:"A",deletedAt:null,lot:{id:"1",buildingId:"B",building},leaseLots:[{lot:{buildingId:"B"}}]}};
}
describe("Lieu de prestation",()=>{
 it.each([true,false])("bail unique, avoir %s",a=>expect(rentalLocation(source(a))).toEqual({line1:"17 rue du Test",city:"Lyon",countryCode:"FR",postCode:"69002"}));
 it("refuse les périmètres discordants",()=>{
  for(const key of ["societyId","buildingId","leaseId","tenantId","invoiceType"]) expect(rentalLocation({...source(),[key]:"autre"})).toBeUndefined();
  expect(rentalLocation({...source(),lease:null})).toBeUndefined();
  expect(rentalLocation({...source(true),creditNoteFor:null})).toBeUndefined();
  const i=source(true);i.creditNoteFor!.tenantId="autre";expect(rentalLocation(i)).toBeUndefined();
 });
 it("refuse les adresses ambiguës",()=>{
  for(const patch of [{city:""},{postalCode:"00000"},{addressLine1:" "},{societyId:"B"},{addressLine2:"annexe"},{country:"BE"},{updatedAt:new Date("2026-09-20")}]) {
   const i=source(true); Object.assign(i.lease.lot.building,patch);expect(rentalLocation(i)).toBeUndefined();
  }
  const i=source();i.lease.leaseLots.push({lot:{buildingId:"C"}});expect(rentalLocation(i)).toBeUndefined();
 });
});
