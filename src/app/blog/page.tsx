import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, Clock, Calendar } from "lucide-react";
import { articles, getCategoryColor } from "./_data/articles";

import { APP_NAME } from "@/lib/constants";
import { publicPageMetadata } from "@/lib/seo";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";

export const metadata: Metadata = publicPageMetadata({
  title: "Blog — gestion locative, réglementation et fiscalité immobilière",
  description:
    "Guides pratiques pour SCI, foncières et gestionnaires : révisions de loyer IRL/ILC/ILAT, comptabilité FEC et TVA, RGPD, pilotage d'une foncière multi-immeubles.",
  path: "/blog",
});

function formatDateFr(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("fr-FR", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default function BlogPage() {
  return (
    <SiteVitrine>
      <Navbar />

      {/* Hero */}
      <section className="bg-gradient-to-b from-muted to-background py-16 sm:py-24">
        <div className="mx-auto max-w-4xl px-6 text-center">
          <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl lg:text-5xl">
            Ressources pour la gestion immobilière professionnelle
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground">
            Guides pratiques, analyses réglementaires et retours d&apos;expérience
            pour structurer et optimiser la gestion de votre patrimoine
            immobilier.
          </p>
        </div>
      </section>

      {/* Articles grid */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
          {articles.map((article) => (
            <Link
              key={article.slug}
              href={`/blog/${article.slug}`}
              className="group flex flex-col rounded-xl border border-border bg-white p-6 transition-all hover:border-[var(--vitrine-cuivre)]/50 hover:shadow-md"
            >
              <div className="mb-4 flex items-center gap-3">
                <span
                  className={`inline-block rounded-full px-3 py-1 text-xs font-medium ${getCategoryColor(article.category)}`}
                >
                  {article.category}
                </span>
              </div>

              <h2 className="mb-3 text-lg font-semibold text-foreground transition-colors group-hover:text-[var(--color-brand-cyan)]">
                {article.title}
              </h2>

              <p className="mb-6 flex-1 text-sm leading-relaxed text-muted-foreground">
                {article.description}
              </p>

              <div className="flex items-center justify-between border-t border-border pt-4">
                <div className="flex items-center gap-4 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5" />
                    {formatDateFr(article.date)}
                  </span>
                  <span className="flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    {article.readTime}
                  </span>
                </div>
                <ArrowRight className="h-4 w-4 text-gray-400 transition-transform group-hover:translate-x-1 group-hover:text-[var(--color-brand-cyan)]" />
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="border-t border-border bg-muted py-16">
        <div className="mx-auto max-w-3xl px-6 text-center">
          <h2 className="text-2xl font-bold text-foreground">
            Passez de la lecture à l&apos;action
          </h2>
          <p className="mt-4 text-muted-foreground">
            {APP_NAME} centralise la gestion de votre patrimoine immobilier :
            baux, facturation, comptabilité FEC, rapprochement bancaire et
            reporting consolidé.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link
              href="/signup"
              className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient-soft px-6 py-3 text-sm font-medium text-white transition-colors hover:opacity-90"
            >
              Démarrer l&apos;essai gratuit
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/contact"
              className="inline-flex items-center gap-2 rounded-lg border border-input bg-white px-6 py-3 text-sm font-medium text-gray-700 transition-colors hover:bg-muted"
            >
              Demander une démonstration
            </Link>
          </div>
        </div>
      </section>

      <Footer />
    </SiteVitrine>
  );
}
