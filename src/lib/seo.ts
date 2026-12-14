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
    rules: [{ userAgent: "*", allow: "/", disallow: ROBOTS_DISALLOW }],
    sitemap: `${PUBLIC_SITE_URL}/sitemap.xml`,
  };
}
