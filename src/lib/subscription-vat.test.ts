import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { subscriptionFiscalProfile as check } from "./subscription-vat";

const identity = { legalForm: "SCI", postalCode: "75007", country: "France", siret: "13002526500013", vatNumber: null };
const input = { payer: "PRO_FR", siret: identity.siret };
const registry = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", registry.mockReset());
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("POSTAL_VAT_FR", "txr_FR");
  vi.stubEnv("POSTAL_VAT_RE", "txr_RE");
});
afterEach(() => {vi.unstubAllEnvs(); vi.unstubAllGlobals();});
function respond(zip: string, status = "A") {
  registry.mockResolvedValueOnce(Response.json({ results: [{ etat_administratif:"A", matching_etablissements:[
    {siret:identity.siret,code_postal:zip,etat_administratif:status},
  ] }] }));
}
it.each(["PRO_FR","PRO_RE","PART_FR","PART_RE"])("valide le territoire et le taux %s", async payer => {
  const zip = payer.endsWith("RE") ? "97400" : "75007";
  respond(zip);
  const r = await check({...identity,postalCode:zip},{...input,payer});
  expect(r.fiscal?.percent).toBe(payer === "PRO_FR" ? 20 : 8.5);
});
it("dispense uniquement le particulier sans SIRET de recherche", async () => {
  const person = {...identity,legalForm:"PERSONNE_PHYSIQUE",siret:null};
  expect((await check(person,{payer:"PART_FR",siret:""})).fiscal?.percent).toBe(8.5);
  expect((await check(person,{payer:"PRO_FR",siret:""})).error).toBeTruthy();
  expect(registry).not.toHaveBeenCalled();
});
it("bloque les déclarations absentes ou incompatibles avant le registre", async () => {
  for (const data of [undefined, {...input,payer:"PRO_RE"}, {...input,rate:"txr_RE"}, {...input,siret:""}, {...input,siret:"13002526500014"}])
    expect((await check(identity,data)).error).toBeTruthy();
  expect((await check({...identity,vatNumber:"FR123"}, {...input,payer:"PART_FR"})).error).toBeTruthy();
  expect(registry).not.toHaveBeenCalled();
});
it("refuse établissement fermé, adresse divergente, panne et taux absents", async () => {
  respond("75007","F"); respond("97400"); registry.mockRejectedValueOnce(Error()); respond("75007");
  vi.stubEnv("POSTAL_VAT_FR",undefined);
  for (let i=0;i<4;i++) expect((await check(identity,input)).error).toBeTruthy();
});
