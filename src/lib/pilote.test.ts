import { describe, expect, it } from "vitest";
import {
  PILOTE_CONTENU,
  PILOTE_GROUPES,
  PILOTE_PATHS,
  REMISE_APRES_PILOTE,
  REMISE_APRES_PILOTE_COURTE,
  candidaturePiloteSchema,
  htmlCandidature,
  lireUtm,
  objetCandidature,
  texteCandidature,
} from "./pilote";
import { isPublicRoute } from "./public-routes";
import { plans } from "@/components/landing/data";

const VALIDE = {
  groupe: "entreprise",
  nom: "Jeanne Martin",
  email: "jeanne@example.com",
  nombreSocietes: "4",
  nombreLots: "85",
  outilActuel: "tableur",
  rgpd: "on",
};

function erreurs(saisie: Record<string, unknown>): string[] {
  const r = candidaturePiloteSchema.safeParse(saisie);
  return r.success ? [] : r.error.errors.map((e) => e.message);
}

describe("formulaire de candidature au pilote", () => {
  it("accepte une candidature complète, téléphone et message facultatifs", () => {
    const r = candidaturePiloteSchema.parse(VALIDE);
    expect(r.nombreSocietes).toBe(4);
    expect(r.nombreLots).toBe(85);
    expect(r.telephone).toBeUndefined();
    expect(r.message).toBeUndefined();
  });

  it.each(["nom", "email", "nombreSocietes", "nombreLots", "outilActuel"])("refuse une candidature sans %s", (champ) => {
    const saisie: Record<string, unknown> = { ...VALIDE };
    delete saisie[champ];
    expect(erreurs(saisie).length).toBeGreaterThan(0);
    expect(erreurs({ ...VALIDE, [champ]: "" }).length).toBeGreaterThan(0);
  });

  it("exige le consentement au traitement de la candidature", () => {
    const saisie: Record<string, unknown> = { ...VALIDE };
    delete saisie.rgpd;
    expect(erreurs(saisie)).toContain("Vous devez accepter le traitement de votre candidature");
    expect(erreurs({ ...VALIDE, rgpd: "off" })).toContain("Vous devez accepter le traitement de votre candidature");
  });

  it("n'accepte que les deux groupes du pilote", () => {
    expect(erreurs({ ...VALIDE, groupe: "sci" })).toEqual([]);
    expect(erreurs({ ...VALIDE, groupe: "pro" })).toContain("Groupe de pilote inconnu");
    const sansGroupe: Record<string, unknown> = { ...VALIDE };
    delete sansGroupe.groupe;
    expect(erreurs(sansGroupe)).toContain("Groupe de pilote inconnu");
  });

  it("refuse un courriel invalide, des nombres non entiers ou nuls, un téléphone fantaisiste", () => {
    expect(erreurs({ ...VALIDE, email: "jeanne" })).toContain("Courriel invalide");
    expect(erreurs({ ...VALIDE, nombreSocietes: "0" }).length).toBe(1);
    expect(erreurs({ ...VALIDE, nombreLots: "12,5" }).length).toBe(1);
    expect(erreurs({ ...VALIDE, telephone: "appelez-moi" })).toContain("Numéro de téléphone invalide");
    expect(erreurs({ ...VALIDE, telephone: "+33 6 12 34 56 78" })).toEqual([]);
  });
});

describe("paramètres de campagne (UTM)", () => {
  it("garde source, campagne et terme (première valeur, nettoyée, tronquée)", () => {
    expect(
      lireUtm({
        utm_source: "linkedin",
        utm_campaign: ["pilote-2027", "doublon"],
        utm_term: "  sci familiale ",
        utm_medium: "cpc",
        autre: "x",
      })
    ).toEqual({ utm_source: "linkedin", utm_campaign: "pilote-2027", utm_term: "sci familiale" });
    expect(lireUtm({ utm_source: "a".repeat(500) }).utm_source).toHaveLength(200);
    expect(lireUtm({})).toEqual({});
  });
});

describe("courriel de candidature", () => {
  const candidature = candidaturePiloteSchema.parse({
    ...VALIDE,
    message: "<b>Bonjour</b>",
    utm_source: "google",
    utm_campaign: "pilote-entreprise",
    utm_term: "logiciel fonciere",
  });

  it("porte un objet distinct par groupe, avec l'offre gratuite du pilote (Pro pour les SCI)", () => {
    expect(objetCandidature(candidature)).toBe("Candidature pilote — Entreprise (offre Enterprise) · Jeanne Martin");
    expect(objetCandidature({ ...candidature, groupe: "sci" })).toBe("Candidature pilote — SCI (offre Pro) · Jeanne Martin");
  });

  it("la ligne « Groupe » cite l'offre Pro pour le groupe SCI", () => {
    const pro = plans.find((p) => p.name === "Pro")!;
    expect(texteCandidature({ ...candidature, groupe: "sci" })).toContain(
      `Groupe : SCI de 3 à 20 lots (offre Pro gratuite pendant le pilote, ${pro.price} € HT/mois)`
    );
    expect(texteCandidature(candidature)).toContain("Groupe : Grands patrimoines multi-sociétés (offre Enterprise");
  });

  it("présente tous les champs lisiblement, UTM compris, valeurs échappées", () => {
    const texte = texteCandidature(candidature);
    for (const attendu of [
      "Nom : Jeanne Martin",
      "Courriel : jeanne@example.com",
      "Téléphone : non renseigné",
      "Nombre de sociétés : 4",
      "Nombre de lots : 85",
      "Outil actuel : Un tableur",
      "Source (utm_source) : google",
      "Campagne (utm_campaign) : pilote-entreprise",
      "Terme (utm_term) : logiciel fonciere",
    ]) {
      expect(texte).toContain(attendu);
    }
    const html = htmlCandidature(candidature);
    expect(html).toContain("&lt;b&gt;Bonjour&lt;/b&gt;");
    expect(html).not.toContain("<b>Bonjour</b>");
  });
});

describe("pages d'arrivée du pilote", () => {
  it("chaque page est publique en chemin exact", () => {
    for (const groupe of PILOTE_GROUPES) {
      expect(isPublicRoute(PILOTE_PATHS[groupe])).toBe(true);
      expect(isPublicRoute(`${PILOTE_PATHS[groupe]}/autre`)).toBe(false);
    }
  });

  it("reprend le message de l'annonce : gratuit, – 30 % pendant 12 mois, points d'étape, témoignage", () => {
    expect(REMISE_APRES_PILOTE).toBe("– 30 % sur votre abonnement pendant 12 mois à l'issue du pilote");
    for (const groupe of PILOTE_GROUPES) {
      const c = PILOTE_CONTENU[groupe];
      expect(c.h1).toMatch(/^Pilote gratuit/);
      expect(c.accroche).toMatch(/gagnez du temps/);
      expect(c.obtenu.join(" ")).toContain(REMISE_APRES_PILOTE);
      expect(c.description).toContain("– 30 % sur l'abonnement pendant 12 mois");
      expect(c.demande.join(" ")).toContain("J+7, J+15 et J+30");
      expect(c.demande.join(" ")).toContain("accord écrit");
      expect(JSON.stringify(c)).not.toMatch(/tarif préférentiel/i);
      // Seule la remise décidée (– 30 % pendant 12 mois) est autorisée : aucun autre pourcentage.
      const remiseAutorisee = /– 30 % (?:sur (?:votre |l')abonnement )?pendant 12 mois/g;
      expect(JSON.stringify(c).match(remiseAutorisee)?.length ?? 0).toBeGreaterThan(0);
      expect(JSON.stringify(c).replace(remiseAutorisee, "")).not.toMatch(/\d\s?%/);
    }
    expect(REMISE_APRES_PILOTE_COURTE).toBe("– 30 % pendant 12 mois à l'issue du pilote");
  });

  it("groupe SCI : offre Pro, banque, rapprochement et relances au déroulé, libre choix de l'offre ensuite", () => {
    const c = PILOTE_CONTENU.sci;
    const deroule = c.deroule.map((e) => e.texte).join(" ");
    expect(deroule).toContain("connexion bancaire");
    expect(deroule).toContain("rapprochés automatiquement");
    expect(deroule).toContain("Relances");
    expect(c.obtenu.join(" ")).toContain("vous choisissez librement votre offre (Starter, Pro…)");
    expect(JSON.stringify(c)).not.toContain("Starter gratuite");
  });

  it("cite l'offre et le prix de son groupe depuis `plans`", () => {
    const enterprise = plans.find((p) => p.name === "Enterprise")!;
    const pro = plans.find((p) => p.name === "Pro")!;
    expect(PILOTE_CONTENU.entreprise.offre.name).toBe("Enterprise");
    expect(PILOTE_CONTENU.entreprise.obtenu[0]).toContain(`${enterprise.price} € HT/mois`);
    expect(PILOTE_CONTENU.sci.offre.name).toBe("Pro");
    expect(PILOTE_CONTENU.sci.obtenu[0]).toContain(`${pro.price} € HT/mois`);
    expect(PILOTE_CONTENU.sci.obtenu[0]).toContain(pro.limits.toLowerCase());
  });
});
