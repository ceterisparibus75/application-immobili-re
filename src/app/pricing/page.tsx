import { DataroomPricing } from "@/components/landing/dataroom-offer";
import { breadcrumbJsonLd, publicPageMetadata } from "@/lib/seo";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { PricingPlans } from "@/components/landing/pricing";
import { jsonLdPricingFaq, jsonLdSoftware, pricingFaqs } from "@/components/landing/data";
import { SiteVitrine } from "@/components/landing/site-vitrine";

const jsonLdBreadcrumb = breadcrumbJsonLd([
  { name: "Accueil", path: "/" },
  { name: "Tarifs", path: "/pricing" },
]);

export const metadata = publicPageMetadata({
  title: "Tarifs du logiciel de gestion locative",
  description:
    "Tarifs MyGestia : Starter à 19 € HT/mois, Pro à 79 € HT/mois, Enterprise à 199 € HT/mois. Gestion locative, comptabilité FEC et banque pour SCI et foncières, 14 jours d'essai sans carte bancaire.",
  path: "/pricing",
});

export default function PricingPage() {
  return (
    <SiteVitrine>
      {/* Logiciel et ses offres (prix HT mensuels et annuels lus dans plans), questions de la page, fil d'Ariane */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdSoftware) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdPricingFaq) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdBreadcrumb) }} />
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20">
        <div className="text-center mb-10">
          <p className="text-primary font-semibold text-sm tracking-wide uppercase mb-3">Tarifs</p>
          <h1 className="text-4xl sm:text-5xl font-extrabold mb-5">
            Tarifs de MyGestia : offres Starter, Pro et Enterprise
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            MyGestia devient vraiment utile quand la gestion devient multi-lots, multi-sociétés et comptable. 14 jours d&apos;essai gratuit, sans carte bancaire.
          </p>
        </div>

        <PricingPlans planHeading="h2" />
        <DataroomPricing />

        <section className="mt-20" aria-labelledby="questions-frequentes">
          <h2 id="questions-frequentes" className="text-2xl font-bold mb-8 text-center">Questions fréquentes</h2>
          <div className="max-w-2xl mx-auto space-y-6 text-sm text-left">
            {pricingFaqs.map((faq, i) => (
              <div key={faq.q} className={i < pricingFaqs.length - 1 ? "border-b pb-5" : undefined}>
                <h3 className="font-bold text-base">{faq.q}</h3>
                <p className="text-muted-foreground mt-2">{faq.a}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
