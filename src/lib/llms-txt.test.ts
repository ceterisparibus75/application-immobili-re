// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildLlmsFullTxt, buildLlmsTxt } from "./llms-txt";
import { GET as getLlms } from "@/app/llms.txt/route";
import { GET as getLlmsFull } from "@/app/llms-full.txt/route";
import { articles } from "@/app/blog/_data/articles";
import { plans } from "@/components/landing/data";
import { SEO_LANDING_SLUGS } from "./seo-landings";

describe("/llms.txt", () => {
  const txt = buildLlmsTxt();

  it("suit le format llmstxt.org : titre H1 puis résumé en citation", () => {
    const lines = txt.split("\n");
    expect(lines[0]).toBe("# MyGestia");
    expect(lines[2].startsWith("> ")).toBe(true);
    expect(txt).toMatch(/^## /m);
  });

  it("donne des liens absolus vers l'accueil, les tarifs, les six pages logiciel, le blog, le contact et les mentions légales", () => {
    const paths = [
      "/",
      "/pricing",
      ...SEO_LANDING_SLUGS.map((s) => `/${s}`),
      ...articles.map((a) => `/blog/${a.slug}`),
      "/contact",
      "/a-propos",
      "/mentions-legales",
    ];
    for (const path of paths) {
      expect(txt).toContain(`](https://www.mygestia.immo${path})`);
    }
    expect(txt).toContain("](https://www.youtube.com/@mygestia)");
    // Aucun lien relatif.
    expect(txt).not.toMatch(/\]\(\//);
  });

  it("ne cite pas les pages de campagne du pilote (noindex)", () => {
    expect(txt).not.toContain("/pilote");
    expect(buildLlmsFullTxt()).not.toContain("/pilote");
  });

  it("reprend l'éditeur des mentions légales et les prix de plans", () => {
    expect(txt).toContain("MTG HOLDING");
    expect(txt).toContain("41 rue de Paris");
    expect(txt).toContain("97400 Saint-Denis");
    expect(txt).toContain("SAS au capital de 750 000 euros, RCS Saint-Denis 913 038 717");
    expect(txt).toContain("directeur de la publication Tra Giang Bui Duc");
    for (const p of plans) {
      expect(txt).toContain(`${p.name} : ${p.price} € HT par mois ou ${p.priceYearly} € HT par an`);
    }
  });

  it("cite les fonctions clés sans chiffre de clients", () => {
    for (const mot of ["quittances", "INSEE", "régularisation", "rapprochement", "Relances", "commerciaux", "Démembrement", "2044", "plateforme agréée", "e-reporting", "Union européenne"]) {
      expect(txt).toContain(mot);
    }
    expect(txt).not.toMatch(/\d+\s*(clients|utilisateurs actifs|entreprises nous font confiance)/i);
  });
});

describe("/llms-full.txt", () => {
  it("contient /llms.txt puis le texte des pages principales", () => {
    const full = buildLlmsFullTxt();
    expect(full.startsWith(buildLlmsTxt().trimEnd())).toBe(true);
    expect(full).toContain("## Contenu des pages");
    expect(full).toContain("Questions fréquentes — Tarifs");
    expect(full).toContain("### À propos de MyGestia");
    expect(full).toContain("foncière familiale qui n'a pas trouvé les outils nécessaires et adaptés");
    expect(full.length).toBeGreaterThan(buildLlmsTxt().length * 3);
  });
});

describe("routes", () => {
  it("servent du texte brut UTF-8", async () => {
    for (const get of [getLlms, getLlmsFull]) {
      const res = get();
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await res.text()).toMatch(/^# MyGestia/);
    }
  });
});
