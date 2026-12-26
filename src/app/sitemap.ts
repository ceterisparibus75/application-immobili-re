import type { MetadataRoute } from "next";
import { articles } from "@/app/blog/_data/articles";
import { PUBLIC_SITE_URL } from "@/lib/seo";
import { SEO_LANDING_SLUGS } from "@/lib/seo-landings";

/** Date de dernière révision du contenu des pages publiques (à mettre à jour avec le contenu). */
const PAGES_REVISEES_LE = new Date("2026-12-26");

type Entry = MetadataRoute.Sitemap[number];

const PAGES: Array<Pick<Entry, "changeFrequency" | "priority"> & { path: string }> = [
  { path: "/", changeFrequency: "weekly", priority: 1.0 },
  { path: "/pricing", changeFrequency: "monthly", priority: 0.9 },
  { path: "/pricing/solutions", changeFrequency: "monthly", priority: 0.8 },
  { path: "/securite", changeFrequency: "monthly", priority: 0.8 },
  { path: "/blog", changeFrequency: "weekly", priority: 0.8 },
  { path: "/contact", changeFrequency: "monthly", priority: 0.7 },
  { path: "/a-propos", changeFrequency: "yearly", priority: 0.6 },
  { path: "/aide", changeFrequency: "monthly", priority: 0.6 },
  { path: "/locaux", changeFrequency: "weekly", priority: 0.5 },
  { path: "/cgu", changeFrequency: "yearly", priority: 0.3 },
  { path: "/cgv", changeFrequency: "yearly", priority: 0.3 },
  { path: "/mentions-legales", changeFrequency: "yearly", priority: 0.3 },
  { path: "/politique-confidentialite", changeFrequency: "yearly", priority: 0.3 },
  { path: "/dpa", changeFrequency: "yearly", priority: 0.3 },
];

/** Guides publics du centre d'aide (src/app/aide/<guide>). */
const GUIDES_AIDE = [
  "demarrage",
  "utilisateurs",
  "patrimoine",
  "locatif",
  "facturation",
  "banque",
  "proprietaire",
  "emprunts",
  "documents",
  "dashboard",
  "securite",
  "candidatures",
  "saisonnier",
  "copropriete",
  "courriers-relances",
  "automatisation",
  "glossaire",
  "depannage",
];

/** Sitemap du domaine canonique (www) uniquement. */
export default function sitemap(): MetadataRoute.Sitemap {
  const pages: MetadataRoute.Sitemap = PAGES.map(({ path, ...rest }) => ({
    url: path === "/" ? PUBLIC_SITE_URL : `${PUBLIC_SITE_URL}${path}`,
    lastModified: PAGES_REVISEES_LE,
    ...rest,
  }));
  // Pages de référencement « logiciel de gestion immobilière » et requêtes voisines.
  const landings: MetadataRoute.Sitemap = SEO_LANDING_SLUGS.map((slug) => ({
    url: `${PUBLIC_SITE_URL}/${slug}`,
    lastModified: PAGES_REVISEES_LE,
    changeFrequency: "monthly",
    priority: 0.9,
  }));
  const blog: MetadataRoute.Sitemap = articles.map((article) => ({
    url: `${PUBLIC_SITE_URL}/blog/${article.slug}`,
    lastModified: new Date(article.date),
    changeFrequency: "monthly",
    priority: 0.7,
  }));
  const aide: MetadataRoute.Sitemap = GUIDES_AIDE.map((guide) => ({
    url: `${PUBLIC_SITE_URL}/aide/${guide}`,
    lastModified: PAGES_REVISEES_LE,
    changeFrequency: "monthly",
    priority: 0.4,
  }));
  return [...pages, ...landings, ...blog, ...aide];
}
