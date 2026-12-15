import Link from "next/link";
import { ArrowRight, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";
import { PhotoArchitecture } from "@/components/landing/photo-architecture";
import { A_PROPOS, A_PROPOS_PATH } from "@/lib/a-propos";
import { aboutPageJsonLd, breadcrumbJsonLd, publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata({
  title: A_PROPOS.metaTitle,
  description: A_PROPOS.metaDescription,
  path: A_PROPOS_PATH,
});

const jsonLdAbout = aboutPageJsonLd({ name: A_PROPOS.metaTitle, description: A_PROPOS.metaDescription, path: A_PROPOS_PATH });
const jsonLdBreadcrumb = breadcrumbJsonLd([
  { name: "Accueil", path: "/" },
  { name: A_PROPOS.title, path: A_PROPOS_PATH },
]);

export default function AProposPage() {
  return (
    <SiteVitrine>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdAbout) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdBreadcrumb) }} />
      <Navbar />

      {/* En-tête bleu nuit */}
      <header className="relative overflow-hidden bg-[var(--vitrine-nuit)] text-white">
        <div className="relative max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-16 pb-16 sm:pt-24 sm:pb-20">
          <nav aria-label="Fil d'Ariane" className="mb-8 flex items-center gap-1.5 text-sm text-[var(--vitrine-sur-nuit)]">
            <Link href="/" className="hover:text-white transition-colors">
              Accueil
            </Link>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="text-white">{A_PROPOS.title}</span>
          </nav>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight leading-tight mb-6">{A_PROPOS.h1}</h1>
          <div aria-hidden="true" className="vitrine-filet-cuivre max-w-xs mb-6" />
          <p className="text-lg sm:text-xl text-[var(--vitrine-sur-nuit)] leading-relaxed max-w-3xl">{A_PROPOS.lead}</p>
        </div>
      </header>

      <main className="py-16 sm:py-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:items-start">
          <div className="space-y-12 max-w-3xl">
            {A_PROPOS.sections.map((section) => (
              <section key={section.title}>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--color-brand-deep)] mb-5">{section.title}</h2>
                <div className="space-y-4 text-base leading-relaxed text-foreground/85">
                  {section.paragraphs.map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                </div>
              </section>
            ))}

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <Link href="/contact">
                <Button size="lg" className="w-full sm:w-auto gap-2 font-semibold">
                  Nous contacter
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
              <Link href="/pricing">
                <Button size="lg" variant="outline" className="w-full sm:w-auto font-semibold">
                  Voir les tarifs
                </Button>
              </Link>
            </div>
          </div>

          {/* Emplacement photo « a-propos » (src/components/landing/photo-architecture.tsx), portrait 4:5 */}
          <div className="relative aspect-[4/5] w-full max-w-sm mx-auto overflow-hidden rounded-xl border border-[var(--vitrine-cuivre)]/40 shadow-brand-lg">
            <PhotoArchitecture emplacement="a-propos" sizes="(min-width: 1024px) 22rem, 90vw" voile={false} />
          </div>
        </div>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
