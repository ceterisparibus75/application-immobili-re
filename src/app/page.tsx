import { DataroomShowcase } from "@/components/landing/dataroom-offer";
import type { Metadata } from "next";
import {
  Navbar,
  Hero,
  SocialProof,
  ProblemSection,
  SolutionSection,
  FeaturesGrid,
  HighlightsBanner,
  HowItWorks,
  GrandsPatrimoines,
  Pricing,
  Solutions,
  Comparison,
  CaseStudies,
  FAQ,
  FinalCTA,
  Footer,
} from "@/components/landing";
import { publicPageMetadata } from "@/lib/seo";
import {
  jsonLdOrganization,
  jsonLdSoftware,
  jsonLdFaq,
} from "@/components/landing/data";
import { SiteVitrine } from "@/components/landing/site-vitrine";

export const metadata: Metadata = publicPageMetadata({
  title: "Logiciel de gestion immobilière et locative pour SCI et foncières | MyGestia",
  absoluteTitle: true,
  description:
    "MyGestia, logiciel de gestion immobilière et locative en ligne pour SCI, holdings et foncières : baux, quittances, révisions IRL/ILC, rapprochement bancaire, comptabilité FEC et reporting multi-sociétés.",
  path: "/",
});

export default function HomePage() {
  return (
    <SiteVitrine>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdOrganization) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdSoftware) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdFaq) }} />

      <Navbar />
      <Hero />
      <SocialProof />
      <ProblemSection />
      <SolutionSection />
      <FeaturesGrid />
      <HighlightsBanner />
      <HowItWorks />
      <GrandsPatrimoines />
        <DataroomShowcase />
      <Pricing />
      <Solutions />
      <Comparison />
      <CaseStudies />
      <FAQ />
      <FinalCTA />
      <Footer />
    </SiteVitrine>
  );
}
