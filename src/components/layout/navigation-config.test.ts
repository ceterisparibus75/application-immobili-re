import { describe, expect, it } from "vitest";

import {
  findActiveNav,
  getNavRubriques,
  groupItemsBySection,
  NAV_RUBRIQUES,
} from "./navigation-config";

/** Toutes les adresses présentes dans le menu avant le regroupement du 14/12/2026 (barre, tiroir, menu du profil). */
const ENTREES_EXISTANTES = [
  "/dashboard",
  "/a-traiter",
  "/patrimoine", "/proprietaire", "/societes", "/patrimoine/immeubles", "/patrimoine/lots",
  "/patrimoine/evaluations", "/copropriete", "/saisonnier",
  "/location", "/location/mise-en-location", "/baux", "/baux/import", "/baux/modeles", "/locataires",
  "/facturation", "/charges", "/baux/revisions", "/relances", "/candidatures", "/tickets",
  "/finances", "/banque", "/banque/factures-fournisseurs", "/releves-gestion", "/emprunts",
  "/comptabilite", "/cashflow", "/comptabilite/previsionnel",
  // « /indices » fusionné dans « /baux/revisions » (onglet Indices INSEE) le 15/12/2026.
  "/documents", "/dataroom", "/courriers", "/documents/preuves-envoi", "/rapports", "/import",
  "/assistant", "/workflows", "/api-docs",
  "/parametres", "/administration/supervision", "/rgpd", "/contacts", "/aide",
  "/compte", "/compte/utilisateurs", "/compte/abonnement", "/parametres/facturation", "/parametres/api",
  "/administration", "/administration/audit", "/administration/fusions",
];

const allOn = { showThirdPartyManagement: true, showSignatureCenter: true };
const allOff = { showThirdPartyManagement: false, showSignatureCenter: false };

function hrefsOf(groupId: string, flags = allOn) {
  const group = getNavRubriques(flags).find((g) => g.id === groupId);
  if (!group) throw new Error(`Rubrique absente : ${groupId}`);
  return group.items.map((item) => item.href);
}

describe("navigation-config — 6 rubriques + entrée « À traiter » (26/12/2026)", () => {
  it("expose exactement les rubriques décidées, dans l'ordre", () => {
    expect(NAV_RUBRIQUES.map((g) => g.title)).toEqual([
      "Tableau de bord",
      "À traiter",
      "Patrimoine",
      "Locatif",
      "Finances",
      "Comptabilité et rapports",
      "Documents et réglages",
    ]);
  });

  it("garde chaque entrée existante, une seule fois", () => {
    const hrefs = NAV_RUBRIQUES.flatMap((g) => g.items.map((item) => item.href));
    for (const href of ENTREES_EXISTANTES) expect(hrefs).toContain(href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("range les entrées dans la rubrique attendue", () => {
    expect(hrefsOf("patrimoine")).toEqual(
      expect.arrayContaining(["/patrimoine/immeubles", "/patrimoine/lots", "/proprietaire", "/societes"]),
    );
    expect(hrefsOf("locatif")).toEqual(
      expect.arrayContaining(["/locataires", "/baux", "/candidatures", "/tickets"]),
    );
    expect(hrefsOf("finances")).toEqual(
      expect.arrayContaining(["/facturation", "/relances", "/banque", "/charges", "/emprunts"]),
    );
    expect(hrefsOf("comptabilite")).toEqual(expect.arrayContaining(["/comptabilite", "/rapports"]));
    expect(hrefsOf("documents-reglages")).toEqual(
      expect.arrayContaining(["/documents", "/courriers", "/parametres", "/compte", "/administration"]),
    );
  });

  it("ne montre le centre de signatures qu’aux gestionnaires autorisés", () => {
    expect(hrefsOf("documents-reglages", allOn)).toContain("/signatures");
    expect(hrefsOf("documents-reglages", allOff)).not.toContain("/signatures");
  });

  it("ne propose les transferts que lorsque le service est activé", () => {
    expect(hrefsOf("documents-reglages").includes("/transferts")).toBe(process.env.NEXT_PUBLIC_TRANSFER_MENU === "on");
  });

  it("ne propose plus l'ancienne page des indices, fusionnée dans Révisions", () => {
    const hrefs = NAV_RUBRIQUES.flatMap((g) => g.items.map((item) => item.href));
    expect(hrefs).not.toContain("/indices");
    expect(hrefsOf("locatif")).toContain("/baux/revisions");
  });

  it("masque le décompte de gestion tiers sans bail sous gestion tiers (condition conservée)", () => {
    expect(hrefsOf("comptabilite", allOff)).not.toContain("/releves-gestion");
    expect(hrefsOf("comptabilite", allOn)).toContain("/releves-gestion");
  });

  it("retient l'entrée la plus précise comme page courante", () => {
    const groups = getNavRubriques(allOn);
    expect(findActiveNav("/baux/revisions", groups)).toEqual({ groupId: "locatif", href: "/baux/revisions" });
    expect(findActiveNav("/baux/abc/gestion-tiers", groups)).toEqual({ groupId: "locatif", href: "/baux" });
    expect(findActiveNav("/parametres/facturation", groups)).toEqual({
      groupId: "documents-reglages",
      href: "/parametres/facturation",
    });
    expect(findActiveNav("/dashboard", groups)).toEqual({ groupId: "tableau-de-bord", href: "/dashboard" });
    expect(findActiveNav("/a-traiter", groups)).toEqual({ groupId: "a-traiter", href: "/a-traiter" });
  });

  it("rattache à sa rubrique une page sans entrée dédiée", () => {
    const groups = getNavRubriques(allOff);
    expect(findActiveNav("/releves-gestion/2026", groups)).toEqual({ groupId: "comptabilite", href: null });
    expect(findActiveNav("/settings/security", groups)).toEqual({ groupId: "documents-reglages", href: null });
    expect(findActiveNav("/notifications", groups)).toEqual({ groupId: "documents-reglages", href: null });
    expect(findActiveNav("/inconnu", groups)).toEqual({ groupId: null, href: null });
  });

  it("regroupe les entrées par sous-titre sans les réordonner", () => {
    const docs = NAV_RUBRIQUES.find((g) => g.id === "documents-reglages")!;
    expect(groupItemsBySection(docs.items).map((s) => s.section)).toEqual([
      "Documents",
      "Automatisation",
      "Réglages",
      "Compte",
      "Administration",
      "Aide",
    ]);
  });
});
