import type { Metadata, MetadataRoute } from "next";

/**
 * Référencement du site public.
 *
 * Le site vitrine est servi sur https://www.mygestia.immo (l'apex redirige vers www).
 * app.mygestia.immo sert la même application mais n'est pas indexé (en-tête
 * X-Robots-Tag dans next.config.ts, robots.txt « Disallow: / » sur cet hôte).
 * Toutes les URL canoniques, Open Graph et du sitemap pointent donc vers www.
 */
export const PUBLIC_SITE_URL = "https://www.mygestia.immo";
export const APP_HOST = "app.mygestia.immo";
export const SITE_NAME = "MyGestia";

/** Image de partage 1200×630, servie statiquement depuis public/. */
export const OG_IMAGE = {
  url: "/og-image.png",
  width: 1200,
  height: 630,
  alt: "MyGestia — logiciel de gestion locative pour SCI et foncières multi-sociétés",
} as const;

interface PublicPageMetadataInput {
  /** Titre de la page, sans le suffixe « | MyGestia » (ajouté par le gabarit du layout). */
  title: string;
  description: string;
  /** Chemin canonique, commençant par « / ». */
  path: string;
  /** Titre complet sans gabarit (page d'accueil). */
  absoluteTitle?: boolean;
  type?: "website" | "article";
  publishedTime?: string;
}

/**
 * Métadonnées d'une page publique : canonique auto-référente sur www, Open Graph
 * et Twitter (image partagée). Les objets openGraph/twitter étant fusionnés de
 * manière superficielle entre segments, chaque page publique les redéfinit en entier.
 */
export function publicPageMetadata({
  title,
  description,
  path,
  absoluteTitle = false,
  type = "website",
  publishedTime,
}: PublicPageMetadataInput): Metadata {
  const fullTitle = absoluteTitle ? title : `${title} | ${SITE_NAME}`;
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: fullTitle,
      description,
      url: path,
      siteName: SITE_NAME,
      locale: "fr_FR",
      type,
      ...(publishedTime ? { publishedTime } : {}),
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [OG_IMAGE.url],
    },
  };
}

/** Pages techniques (connexion, inscription, portail, liens partagés) : jamais indexées. */
export const NOINDEX_METADATA: Metadata = {
  robots: { index: false, follow: false },
};

/** Espaces privés de l'application : jamais explorés. */
const ROBOTS_DISALLOW = [
  "/dashboard",
  "/api/",
  "/patrimoine",
  "/baux",
  "/locataires",
  "/facturation",
  "/comptabilite",
  "/banque",
  "/relances",
  "/rapports",
  "/rgpd",
  "/administration",
  "/societes",
  "/proprietaire",
  "/parametres",
  "/portal/",
  "/settings/",
];

/**
 * Robots d'IA explicitement autorisés (décision du 15/12/2026 : tout autoriser,
 * réponse ET entraînement, pour la visibilité dans les assistants). Un groupe
 * propre à un robot remplace le groupe « * » : il reprend donc les mêmes
 * interdictions sur les espaces privés.
 */
export const AI_CRAWLERS = [
  // OpenAI
  "GPTBot", "OAI-SearchBot", "ChatGPT-User",
  // Anthropic
  "ClaudeBot", "Claude-SearchBot", "Claude-User",
  // Perplexity
  "PerplexityBot", "Perplexity-User",
  // Mistral AI (docs.mistral.ai/robots)
  "MistralAI-User", "MistralAI-Index", "MistralAI-Training",
  // Google, Apple, Common Crawl, Meta
  "Google-Extended", "Applebot-Extended", "CCBot", "Meta-ExternalAgent",
] as const;

/** Hôte de la requête, sans port et en minuscules (en-tête du proxy Vercel prioritaire). */
export function requestHost(h: Pick<Headers, "get">): string {
  const raw = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  return raw.split(",")[0].trim().split(":")[0].toLowerCase();
}

export function robotsForHost(host: string): MetadataRoute.Robots {
  // L'hôte applicatif sert le même site que www : rien n'y est indexable.
  if (host === APP_HOST) {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ROBOTS_DISALLOW },
      { userAgent: [...AI_CRAWLERS], allow: "/", disallow: ROBOTS_DISALLOW },
    ],
    sitemap: `${PUBLIC_SITE_URL}/sitemap.xml`,
  };
}

/* ─── Éditeur (données structurées, llms.txt) ───────────────────────────── */

/**
 * Éditeur du site, identique aux mentions légales (src/app/mentions-legales/page.tsx) :
 * toute modification se reporte dans les deux.
 */
export const PUBLISHER = {
  legalName: "MTG HOLDING",
  /** Forme sociale et capital (décision du propriétaire, 15/12/2026). */
  legalForm: "SAS",
  shareCapital: "750 000 euros",
  /** Numéro SIREN, déjà publié dans les mentions légales. */
  siren: "913 038 717",
  rcsCity: "Saint-Denis",
  /** Directeur de la publication (mentions légales). */
  publicationDirector: "Tra Giang Bui Duc",
  brand: SITE_NAME,
  streetAddress: "41 rue de Paris",
  postalCode: "97400",
  locality: "Saint-Denis",
  region: "La Réunion",
  country: "FR",
  email: "contact@mygestia.immo",
  /** Profils officiels (schema.org sameAs). Pas de LinkedIn tant que la page entreprise n'existe pas (le profil du dirigeant va dans founder). */
  sameAs: ["https://www.youtube.com/@mygestia"],
  founder: { name: "Tra Giang Bui Duc", jobTitle: "Dirigeant", sameAs: "https://www.linkedin.com/in/tra-giang-bui-duc-085a35406/" },
} as const;

/** Identité légale complète : « MTG HOLDING, SAS au capital de 750 000 euros, RCS Saint-Denis 913 038 717 ». */
export const PUBLISHER_LEGAL_IDENTITY =
  `${PUBLISHER.legalName}, ${PUBLISHER.legalForm} au capital de ${PUBLISHER.shareCapital}, RCS ${PUBLISHER.rcsCity} ${PUBLISHER.siren}`;

export const ORGANIZATION_ID = `${PUBLIC_SITE_URL}/#organization`;

/** Nœud schema.org Organization de l'éditeur (accueil, auteur et éditeur des articles). */
export function organizationJsonLd() {
  return {
    "@type": "Organization",
    "@id": ORGANIZATION_ID,
    name: PUBLISHER.legalName,
    legalName: PUBLISHER.legalName,
    alternateName: PUBLISHER.brand,
    brand: { "@type": "Brand", name: PUBLISHER.brand },
    url: PUBLIC_SITE_URL,
    logo: { "@type": "ImageObject", url: `${PUBLIC_SITE_URL}/logo-mygestia.svg` },
    email: PUBLISHER.email,
    identifier: { "@type": "PropertyValue", propertyID: "SIREN", value: PUBLISHER.siren.replace(/\s/g, "") },
    sameAs: [...PUBLISHER.sameAs],
    founder: { "@type": "Person", name: PUBLISHER.founder.name, jobTitle: PUBLISHER.founder.jobTitle, sameAs: PUBLISHER.founder.sameAs },
    address: {
      "@type": "PostalAddress",
      streetAddress: PUBLISHER.streetAddress,
      postalCode: PUBLISHER.postalCode,
      addressLocality: PUBLISHER.locality,
      addressRegion: PUBLISHER.region,
      addressCountry: PUBLISHER.country,
    },
  };
}

interface PricedPlan {
  name: string;
  description: string;
  price: number;
  priceYearly: number;
}

/**
 * Offres schema.org d'un abonnement : prix HT (TVA non comprise), périodicité mensuelle
 * (UnitPriceSpecification, referenceQuantity 1 mois) et, en complément, le prix annuel.
 */
export function planOffersJsonLd(plans: readonly PricedPlan[]) {
  return plans.map((p) => ({
    "@type": "Offer",
    name: p.name,
    description: p.description,
    url: `${PUBLIC_SITE_URL}/pricing`,
    price: p.price,
    priceCurrency: "EUR",
    availability: "https://schema.org/InStock",
    seller: { "@type": "Organization", "@id": ORGANIZATION_ID, name: PUBLISHER.legalName },
    priceSpecification: [
      {
        "@type": "UnitPriceSpecification",
        price: p.price,
        priceCurrency: "EUR",
        valueAddedTaxIncluded: false,
        unitText: "mois",
        billingDuration: "P1M",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
      },
      {
        "@type": "UnitPriceSpecification",
        price: p.priceYearly,
        priceCurrency: "EUR",
        valueAddedTaxIncluded: false,
        unitText: "an",
        billingDuration: "P1Y",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "ANN" },
      },
    ],
  }));
}

/** FAQPage schema.org à partir de questions / réponses affichées sur la page. */
export function faqPageJsonLd(faqs: readonly { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

/** Fil d'Ariane schema.org (chemins relatifs convertis en URL absolues www). */
export function breadcrumbJsonLd(items: readonly { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: `${PUBLIC_SITE_URL}${item.path}`,
    })),
  };
}

/** Page « À propos » schema.org (AboutPage) : la page porte sur l'éditeur (nœud Organization complet). */
export function aboutPageJsonLd({ name, description, path }: { name: string; description: string; path: string }) {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": `${PUBLIC_SITE_URL}${path}#page`,
    name,
    description,
    url: `${PUBLIC_SITE_URL}${path}`,
    inLanguage: "fr-FR",
    isPartOf: { "@type": "WebSite", name: SITE_NAME, url: PUBLIC_SITE_URL },
    about: { "@id": ORGANIZATION_ID },
    mainEntity: organizationJsonLd(),
  };
}
