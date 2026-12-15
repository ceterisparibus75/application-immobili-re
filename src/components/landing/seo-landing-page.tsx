import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, Check, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Navbar } from "./navbar";
import { Footer } from "./footer";
import { FinalCTA } from "./final-cta";
import { CookieBanner } from "./cookie-banner";
import { APP_NAME, jsonLdSoftware, plans } from "./data";
import { articles as blogArticles } from "@/app/blog/_data/articles";
import { PUBLIC_SITE_URL, publicPageMetadata } from "@/lib/seo";
import { SEO_LANDINGS, type SeoLandingSlug } from "@/lib/seo-landings";
import { SiteVitrine } from "./site-vitrine";

/** Métadonnées d'une page d'atterrissage de référencement (canonique www, Open Graph). */
export function seoLandingMetadata(slug: SeoLandingSlug): Metadata {
  const page = SEO_LANDINGS[slug];
  return publicPageMetadata({
    title: page.metaTitle,
    absoluteTitle: true,
    description: page.metaDescription,
    path: `/${page.slug}`,
  });
}

/** Données structurées : fil d'Ariane, FAQ et page décrivant le logiciel. */
function buildJsonLd(slug: SeoLandingSlug): object[] {
  const page = SEO_LANDINGS[slug];
  const url = `${PUBLIC_SITE_URL}/${page.slug}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Accueil", item: `${PUBLIC_SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: page.label, item: url },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: page.metaTitle,
      description: page.metaDescription,
      url,
      inLanguage: "fr-FR",
      about: { ...jsonLdSoftware, "@context": undefined },
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: page.faqs.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    },
  ];
}

export function SeoLandingPage({ slug }: { slug: SeoLandingSlug }) {
  const page = SEO_LANDINGS[slug];
  const related = page.related.map((s) => SEO_LANDINGS[s]);
  const relatedArticles = page.articles
    .map((s) => blogArticles.find((a) => a.slug === s))
    .filter((a): a is (typeof blogArticles)[number] => a !== undefined);

  return (
    <SiteVitrine>
      {buildJsonLd(slug).map((data, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />
      ))}

      <Navbar />

      {/* En-tête */}
      <header className="pt-28 pb-16 sm:pt-36 sm:pb-20 bg-gradient-to-b from-muted to-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <nav aria-label="Fil d'Ariane" className="mb-8 flex items-center gap-1.5 text-sm text-muted-foreground">
            <Link href="/" className="hover:text-foreground transition-colors">
              Accueil
            </Link>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="text-foreground">{page.label}</span>
          </nav>
          <p className="text-[var(--color-brand-cyan)] font-semibold text-sm tracking-wide uppercase mb-3">
            {page.eyebrow}
          </p>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight leading-tight text-[var(--color-brand-deep)] mb-6">
            {page.h1}
          </h1>
          <p className="text-lg text-muted-foreground leading-relaxed mb-8">{page.lead}</p>
          <div className="flex flex-col sm:flex-row gap-3">
            <Link href="/signup">
              <Button size="lg" className="w-full sm:w-auto gap-2 font-semibold">
                Démarrer l&apos;essai gratuit
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link href="/contact">
              <Button size="lg" variant="outline" className="w-full sm:w-auto font-semibold">
                Demander une démonstration
              </Button>
            </Link>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Sans carte bancaire, sans engagement.</p>
        </div>
      </header>

      {/* Contenu */}
      <main className="py-16 sm:py-20 bg-white">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-14">
          {page.sections.map((section) => (
            <section key={section.title}>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--color-brand-deep)] mb-5">
                {section.title}
              </h2>
              <div className="space-y-4 text-base leading-relaxed text-gray-700">
                {section.paragraphs.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </div>
              {section.bullets && (
                <ul className="mt-5 space-y-3">
                  {section.bullets.map((b) => (
                    <li key={b} className="flex gap-3 text-base leading-relaxed text-gray-700">
                      <Check className="h-5 w-5 mt-0.5 shrink-0 text-[var(--color-brand-cyan)]" aria-hidden />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}

          <section>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--color-brand-deep)] mb-5">
              Tarifs
            </h2>
            <p className="text-base leading-relaxed text-gray-700">
              {APP_NAME} est proposé en {plans.length} offres mensuelles :{" "}
              {plans.map((p) => `${p.name} à ${p.price} € HT (${p.limits})`).join(", ")}. Chaque offre s&apos;essaie
              gratuitement pendant 14 jours.{" "}
              <Link href="/pricing" className="font-medium text-[var(--color-brand-cyan)] hover:underline">
                Comparer les offres
              </Link>
              .
            </p>
          </section>

          {/* FAQ */}
          <section>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--color-brand-deep)] mb-2">
              Questions fréquentes
            </h2>
            <div>
              {page.faqs.map((faq) => (
                <div key={faq.q} className="border-b border-border/60 last:border-b-0 py-5">
                  <h3 className="font-semibold text-[var(--color-brand-deep)] mb-2">{faq.q}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{faq.a}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Maillage interne */}
          <section className="grid gap-8 sm:grid-cols-2">
            <div>
              <h2 className="text-lg font-semibold text-[var(--color-brand-deep)] mb-3">Voir aussi</h2>
              <ul className="space-y-2">
                {related.map((r) => (
                  <li key={r.slug}>
                    <Link href={`/${r.slug}`} className="text-sm text-[var(--color-brand-cyan)] hover:underline">
                      {r.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            {relatedArticles.length > 0 && (
              <div>
                <h2 className="text-lg font-semibold text-[var(--color-brand-deep)] mb-3">À lire sur le blog</h2>
                <ul className="space-y-2">
                  {relatedArticles.map((a) => (
                    <li key={a.slug}>
                      <Link href={`/blog/${a.slug}`} className="text-sm text-[var(--color-brand-cyan)] hover:underline">
                        {a.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      </main>

      <FinalCTA />
      <Footer />
      <CookieBanner />
    </SiteVitrine>
  );
}
