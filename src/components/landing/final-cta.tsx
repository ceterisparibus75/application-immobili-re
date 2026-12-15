import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PhotoArchitecture } from "./photo-architecture";

export function FinalCTA() {
  return (
    <section className="relative overflow-hidden py-24 sm:py-32">
      <div className="absolute inset-0 bg-brand-gradient" />
      {/* Emplacement photo « appel-final » (src/components/landing/photo-architecture.tsx) */}
      <PhotoArchitecture emplacement="appel-final" />
      <div aria-hidden="true" className="vitrine-filet-cuivre absolute inset-x-0 top-0" />

      <div className="relative max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        <h2 className="text-3xl sm:text-4xl lg:text-5xl font-bold mb-5 text-white">
          Prêt à structurer votre gestion immobilière ?
        </h2>
        <p className="text-lg text-[var(--vitrine-sur-nuit)] mb-10 max-w-xl mx-auto leading-relaxed">
          Évaluez MyGestia pendant 14 jours. Aucun engagement, aucune carte bancaire.
        </p>
        <div className="flex flex-col sm:flex-row justify-center gap-4">
          <Link href="/signup">
            <Button
              size="lg"
              className="w-full sm:w-auto text-base px-8 h-13 gap-2 vitrine-bouton-cuivre font-bold rounded-lg shadow-xl"
            >
              Démarrer l&apos;essai gratuit
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
          <Link href="/contact">
            <Button
              size="lg"
              className="w-full sm:w-auto text-base px-8 h-13 bg-transparent text-white hover:bg-white/10 font-bold border-2 border-white/40 rounded-lg"
            >
              Demander une démonstration
            </Button>
          </Link>
        </div>
      </div>
    </section>
  );
}
