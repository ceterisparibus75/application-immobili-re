// @vitest-environment node
import { describe, it, expect } from "vitest";
import { AI_CRAWLERS, publicPageMetadata, requestHost, robotsForHost, PUBLIC_SITE_URL } from "./seo";
import sitemap from "@/app/sitemap";
import { articles } from "@/app/blog/_data/articles";

function headersOf(values: Record<string, string>) {
  return { get: (k: string) => values[k.toLowerCase()] ?? null };
}

describe("robots.txt selon l'hôte", () => {
  it("interdit toute exploration sur app.mygestia.immo", () => {
    const robots = robotsForHost("app.mygestia.immo");
    expect(robots.rules).toEqual([{ userAgent: "*", disallow: "/" }]);
    expect(robots.sitemap).toBeUndefined();
  });

  it("autorise le site public et annonce le sitemap www", () => {
    const robots = robotsForHost("www.mygestia.immo");
    expect(robots.sitemap).toBe("https://www.mygestia.immo/sitemap.xml");
    const rules = Array.isArray(robots.rules) ? robots.rules[0] : robots.rules;
    expect(rules.allow).toBe("/");
    expect(rules.disallow).toContain("/dashboard");
  });

  it("autorise explicitement les robots d'IA, Mistral compris, sans ouvrir les espaces privés", () => {
    const robots = robotsForHost("www.mygestia.immo");
    const rules = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
    const ai = rules.find((r) => Array.isArray(r.userAgent));
    expect(ai?.userAgent).toEqual(expect.arrayContaining(["GPTBot", "ClaudeBot", "PerplexityBot", "MistralAI-User", "Google-Extended"]));
    expect(ai?.allow).toBe("/");
    expect(ai?.disallow).toContain("/dashboard");
    expect(AI_CRAWLERS).toContain("MistralAI-Training");
  });

  it("lit l'hôte transmis par le proxy, sans port ni casse", () => {
    expect(requestHost(headersOf({ "x-forwarded-host": "App.MyGestia.immo:443", host: "x.vercel.app" }))).toBe(
      "app.mygestia.immo"
    );
    expect(requestHost(headersOf({ host: "www.mygestia.immo" }))).toBe("www.mygestia.immo");
    expect(requestHost(headersOf({}))).toBe("");
  });
});

describe("métadonnées des pages publiques", () => {
  it("canonique auto-référente, titre sans doublon de marque, image de partage", () => {
    const meta = publicPageMetadata({ title: "Tarifs", description: "d", path: "/pricing" });
    expect(meta.title).toBe("Tarifs");
    expect(meta.alternates?.canonical).toBe("/pricing");
    expect(meta.openGraph?.title).toBe("Tarifs | MyGestia");
    expect(meta.openGraph?.images).toEqual([expect.objectContaining({ url: "/og-image.png", width: 1200, height: 630 })]);
  });

  it("titre absolu pour l'accueil (pas de gabarit)", () => {
    const meta = publicPageMetadata({ title: "Accueil complet", description: "d", path: "/", absoluteTitle: true });
    expect(meta.title).toEqual({ absolute: "Accueil complet" });
  });
});

describe("sitemap", () => {
  const entries = sitemap();
  it("ne liste que des URL www avec date de modification", () => {
    for (const e of entries) {
      expect(e.url.startsWith(PUBLIC_SITE_URL)).toBe(true);
      expect(e.lastModified).toBeInstanceOf(Date);
    }
  });
  it("liste la page À propos", () => {
    expect(entries.map((e) => e.url)).toContain(`${PUBLIC_SITE_URL}/a-propos`);
  });
  it("liste tous les articles du blog", () => {
    for (const a of articles) {
      expect(entries.map((e) => e.url)).toContain(`${PUBLIC_SITE_URL}/blog/${a.slug}`);
    }
  });
});

describe("données structurées de l'éditeur et des offres", () => {
  it("Organization cohérente avec les mentions légales", async () => {
    const { organizationJsonLd } = await import("./seo");
    const org = organizationJsonLd();
    expect(org.name).toBe("MTG HOLDING");
    expect(org.alternateName).toBe("MyGestia");
    expect(org.email).toBe("contact@mygestia.immo");
    expect(org.sameAs).toEqual(["https://www.youtube.com/@mygestia"]);
    expect(org.identifier).toEqual({ "@type": "PropertyValue", propertyID: "SIREN", value: "913038717" });
    expect(org.address).toMatchObject({
      streetAddress: "41 rue de Paris",
      postalCode: "97400",
      addressLocality: "Saint-Denis",
      addressRegion: "La Réunion",
      addressCountry: "FR",
    });
  });

  it("identité légale : SAS au capital de 750 000 euros, RCS Saint-Denis, directeur de la publication", async () => {
    const { PUBLISHER, PUBLISHER_LEGAL_IDENTITY } = await import("./seo");
    expect(PUBLISHER_LEGAL_IDENTITY).toBe("MTG HOLDING, SAS au capital de 750 000 euros, RCS Saint-Denis 913 038 717");
    expect(PUBLISHER.publicationDirector).toBe("Tra Giang Bui Duc");
  });

  it("page À propos : AboutPage sur l'éditeur", async () => {
    const { aboutPageJsonLd, ORGANIZATION_ID } = await import("./seo");
    const page = aboutPageJsonLd({ name: "À propos", description: "d", path: "/a-propos" });
    expect(page["@type"]).toBe("AboutPage");
    expect(page.url).toBe("https://www.mygestia.immo/a-propos");
    expect(page.about).toEqual({ "@id": ORGANIZATION_ID });
    expect(page.mainEntity["@id"]).toBe(ORGANIZATION_ID);
  });

  it("offres HT à périodicité mensuelle", async () => {
    const { planOffersJsonLd } = await import("./seo");
    const [offer] = planOffersJsonLd([{ name: "Starter", description: "d", price: 19, priceYearly: 190 }]);
    expect(offer.price).toBe(19);
    expect(offer.priceSpecification[0]).toMatchObject({
      "@type": "UnitPriceSpecification",
      price: 19,
      priceCurrency: "EUR",
      valueAddedTaxIncluded: false,
      billingDuration: "P1M",
      referenceQuantity: { unitCode: "MON", value: 1 },
    });
    expect(offer.priceSpecification[1]).toMatchObject({ price: 190, billingDuration: "P1Y" });
  });

  it("fil d'Ariane en URL absolues www", async () => {
    const { breadcrumbJsonLd } = await import("./seo");
    const bc = breadcrumbJsonLd([{ name: "Accueil", path: "/" }, { name: "Blog", path: "/blog" }]);
    expect(bc.itemListElement[1]).toEqual({ "@type": "ListItem", position: 2, name: "Blog", item: "https://www.mygestia.immo/blog" });
  });
});
