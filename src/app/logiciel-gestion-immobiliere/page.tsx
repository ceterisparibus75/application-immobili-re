import { SeoLandingPage, seoLandingMetadata } from "@/components/landing/seo-landing-page";

export const metadata = seoLandingMetadata("logiciel-gestion-immobiliere");

export default function Page() {
  return <SeoLandingPage slug="logiciel-gestion-immobiliere" />;
}
