// @vitest-environment node
import {it,expect} from "vitest";
import {generateFacturXml,type EInvoiceData} from "./einvoice-generator";
import {shouldPrintLatePaymentPenalties} from "./late-payment-mentions";
const SOCIETY = {
  name: "SCI Les Pins",
  siret: "12345678901234",
  email: "exemple@example.invalid",
  addressLine1: "12 rue de la Paix",
  postalCode: "75001",
  city: "Paris",
  country: "France",
  vatNumber: "FR12123456789",
  vatRegime: "TVA",
};

// Bail commercial avec option TVA, locataire société
const B2B_TAXED: EInvoiceData = {
  invoiceNumber: "SCI1-2026-0042",
  invoiceType: "APPEL_LOYER",
  issueDate: "2026-10-01T00:00:00.000Z",
  dueDate: "2026-10-05T00:00:00.000Z",
  periodStart: "2026-10-01T00:00:00.000Z",
  periodEnd: "2026-10-31T00:00:00.000Z",
  totalHT: 1200,
  totalVAT: 240,
  totalTTC: 1440,
  previousBalance: 0,
  isAvoir: false,
  society: SOCIETY,
  tenant: { name: "Boulangerie Martin SAS", address: "3 avenue Foch 69006 Lyon" },
  lines: [
    { label: "Loyer octobre 2026", totalHT: 1000, vatRate: 20, totalTTC: 1200 },
    { label: "Provision sur charges octobre 2026", totalHT: 200, vatRate: 20, totalTTC: 240 },
  ],
  payments: [],
  buyer: { siren: "98765432100011", vatNumber: "FR34987654321", email: "compta@martin.test" },
  leaseType: "COMMERCIAL_369",
};

const AVOIR: EInvoiceData = {
  ...B2B_TAXED,
  invoiceNumber: "SCI1AV-2026-0001",
  invoiceType: "AVOIR",
  isAvoir: true,
  totalHT: -1000,
  totalVAT: -200,
  totalTTC: -1200,
  lines: [{ label: "Annulation loyer octobre 2026", totalHT: -1000, vatRate: 20, totalTTC: -1200 }],
  precedingInvoice: { number: "SCI1-2026-0042", issueDate: "2026-10-01T00:00:00.000Z" },
};
it.each([AVOIR,{...B2B_TAXED,leaseType:"HABITATION"}])("PDF et XML sans exigibilité sur $invoiceType / $leaseType",async data=>{
 expect(shouldPrintLatePaymentPenalties(data)).toBe(false);
 const xml=await generateFacturXml(data);
 for(const code of ["PMD","PMT","AAB"]) expect(xml).toContain(">"+code+"<");
 expect(xml).not.toMatch(/pénalités exigibles|40 €/);
});
it("la formule commerciale demeure sans taux figé sur les deux semestres",async()=>{
 for(const date of ["2026-12-31","2027-01-01"]){
  const xml=await generateFacturXml({...B2B_TAXED,issueDate:date+"T00:00:00Z",dueDate:date+"T00:00:00Z"});
  expect(xml).toContain("10 points");
  expect(xml).toContain("trois fois");
  expect(xml).toContain("40 €");
 }
});

// Oracle de recette indépendant, sans appel au moteur de facturation.
// Jours civils ISO, capital constant de 36 500 EUR, hypothèse ACT/365.
function taux(jour:string, particulier:boolean) {
 if(jour<"2026-07-01" || jour>="2027-07-01") throw Error("semestre inconnu");
 return jour<"2027-01-01" ? (particulier?684:275) : (particulier?757:333);
}
const jours=["2026-12-31","2027-01-01"];
it.each([[false,608],[true,1441]] as const)("simulation intérêt simple, créancier particulier %s", (particulier,attendu)=>{
 const capitalCentimes=3_650_000;
 const cents=jours.reduce((sum,j)=>sum+capitalCentimes*taux(j,particulier)/(365*10_000),0);
 expect(cents).toBe(attendu);
 expect(()=>taux("2027-07-01",particulier)).toThrow();
});
it("simulation L441-10, clause fixe à 9 %, clause indexée et BCE fictive",()=>{
 const minimum=jours.map(j=>3*taux(j,false));
 expect(minimum).toEqual([825,999]);
 expect(minimum.map(n=>900>=n)).toEqual([true,false]);
 expect([200,225].map(bce=>bce+1000)).toEqual([1200,1225]);
});
it.each([
 ["ordinaire",0,275],["prêt",11,275],["différé",11,275],
 ["prêt",12,608],["différé",12,608],
] as const)("simulation du jugement au 1er janvier, %s %i mois",(cas,mois,total)=>{
 const exception=(cas==="prêt" || cas==="différé") && mois>=12;
 const suite=jours.filter(j=>exception || j<"2027-01-01");
 expect(suite.reduce((sum,j)=>sum+taux(j,false),0)).toBe(total);
});
