// @vitest-environment node
import {it,expect} from "vitest";
import {classify,resolvePortal,suggestPortal,portals} from "./syndic-provider";
import {reportBuildings} from "./syndic-links";

const meta={filename:"Décompte annuel 2025.pdf"};
it("réserve les rattachements aux années explicites et isole les appels",()=>{
  expect(classify("Apurement de Charges 2025.pdf",[])).toEqual({kind:"STATEMENT",fiscalYear:2025});
  expect(classify(meta.filename,[])).toEqual({kind:"STATEMENT",fiscalYear:2025});
  expect(classify("Appels_de_fonds_2025.pdf",["Exercice-2025"])).toEqual({kind:"CALL",fiscalYear:null});
  expect(classify("Facture du 02-01-2026.pdf",[]).fiscalYear).toBeNull();
  expect(classify("Décompte 2024-2025.pdf",["Exercice-2025"]).fiscalYear).toBeNull();
  expect(classify("Réparation.pdf",["Exercice-2025"])).toEqual({kind:"PROOF",fiscalYear:2025});
  expect(classify("Décompte de gestion.pdf",[]).kind).toBe("PROOF");
  expect([...reportBuildings({buildings:[{buildingId:"a"},{buildingId:"b"}]},"x")]).toEqual(["a","b"]);
});

it("distingue le portail régional de MyCitya et respecte le choix du syndic",()=>{
  expect(suggestPortal("Square Habitat Nord de France - Syndic")).toBe("ndf");
  expect(suggestPortal("Administra SAS")).toBe("administra");
  expect(suggestPortal("Foncia Normandie")).toBe("foncia");
  expect(resolvePortal("ndf","")?.url).toBe("https://sqhndf.monespaceclient.immo/");
  expect(resolvePortal("citya","")?.url).toBe("https://www.citya.com/mycitya");
  for(const p of portals.filter(p=>p.url))expect(resolvePortal(p.id,"https://autre.fr")?.url).toBe(p.url);
});
it("limite les liens personnalisés aux pages publiques HTTPS",()=>{
  for(const url of ["https://localhost","http://exemple.fr","https://user@exemple.fr","https://exemple.fr/?code=1","https://exemple.fr/#x","javascript:alert(1)","https://127.0.0.1"])
    expect(resolvePortal("custom",url)).toBeNull();
  expect(resolvePortal("custom","https://agence.fr/connexion")?.url).toBe("https://agence.fr/connexion");
});

it("distingue la répartition Foncia de la situation et exige un exercice entier",()=>{
  expect(classify("BILAN-CHARGES-20250101-20251231.pdf",[])).toEqual({kind:"STATEMENT",fiscalYear:2025});
  expect(classify("SITUATION-COMPTE-20250101-20251231.pdf",[])).toEqual({kind:"PROOF",fiscalYear:2025});
  expect(classify("BILAN-CHARGES-20250101-20261231.pdf",[]).fiscalYear).toBeNull();
});
it("classe le relevé annuel Foncia sans attribuer un exercice certain aux travaux pluriannuels",()=>{
  expect(classify("RGDD_N_20250101-20251231.pdf",[])).toEqual({kind:"PROOF",fiscalYear:2025});
  expect(classify("RGDD_TRAVAUX_20250101-20251231_FACADE.pdf",[]).fiscalYear).toBeNull();
});
