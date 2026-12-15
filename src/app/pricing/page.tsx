import { publicPageMetadata } from "@/lib/seo";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { PricingPlans } from "@/components/landing/pricing";

export const metadata = publicPageMetadata({
  title: "Tarifs du logiciel de gestion locative",
  description:
    "Tarifs MyGestia : Starter à 19 € HT/mois, Pro à 79 € HT/mois, Enterprise à 199 € HT/mois. Gestion locative, comptabilité FEC et banque pour SCI et foncières, 14 jours d'essai sans carte bancaire.",
  path: "/pricing",
});

export default function PricingPage() {
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20">
        <div className="text-center mb-10">
          <p className="text-primary font-semibold text-sm tracking-wide uppercase mb-3">Tarifs</p>
          <h1 className="text-4xl sm:text-5xl font-extrabold mb-5">
            Des offres pensées pour les patrimoines structurés
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            MyGestia devient vraiment utile quand la gestion devient multi-lots, multi-sociétés et comptable. 14 jours d&apos;essai gratuit, sans carte bancaire.
          </p>
        </div>

        <PricingPlans planHeading="h2" />

        <div className="mt-20 text-center">
          <h3 className="text-2xl font-bold mb-8">Questions fréquentes</h3>
          <div className="max-w-2xl mx-auto space-y-6 text-sm text-left">
            <div className="border-b pb-5">
              <p className="font-bold text-base">Puis-je changer d&apos;offre à tout moment ?</p>
              <p className="text-muted-foreground mt-2">Oui. Le passage à une offre supérieure est immédiat, avec un calcul au prorata. Le passage à une offre inférieure prend effet à la fin de la période en cours.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">L&apos;essai gratuit est-il vraiment sans engagement ?</p>
              <p className="text-muted-foreground mt-2">Oui. Aucune carte bancaire n&apos;est requise pour commencer. Vous pouvez annuler à tout moment pendant les 14 jours d&apos;essai.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">Mes données sont-elles en sécurité ?</p>
              <p className="text-muted-foreground mt-2">Absolument. Chiffrement AES-256 pour les données sensibles, données hébergées dans l&apos;Union européenne, journal d&apos;audit complet et conformité RGPD.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">Que se passe-t-il si je dépasse les limites de mon plan ?</p>
              <p className="text-muted-foreground mt-2">Vous serez invité à passer au plan supérieur. Vos données existantes ne seront jamais supprimées.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">Que comprend l&apos;essai gratuit ?</p>
              <p className="text-muted-foreground mt-2">Pendant 14 jours, vous accédez à toutes les fonctionnalités de votre plan sans restriction. Aucune carte bancaire n&apos;est requise. À la fin de l&apos;essai, choisissez de vous abonner ou vos données seront conservées 30 jours.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">Quelles fonctionnalités sont réservées au plan Enterprise ?</p>
              <p className="text-muted-foreground mt-2">Le plan Enterprise inclut : lots et sociétés illimités, assistant IA (chatbot conversationnel, génération de courriers, prédiction des impayés), signature électronique, import documentaire assisté par IA, accès API et intégrations, et un support dédié. La facturation électronique B2B 2026 est en cours d&apos;intégration.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">Puis-je importer mes données existantes ?</p>
              <p className="text-muted-foreground mt-2">Oui. Vous pouvez commencer par un compte démo, importer un bail PDF avec vérification assistée par IA, puis compléter progressivement immeubles, lots, locataires, soldes et comptes bancaires.</p>
            </div>
            <div className="border-b pb-5">
              <p className="font-bold text-base">À partir de quand MyGestia est-il pertinent ?</p>
              <p className="text-muted-foreground mt-2">Pour un seul logement, un outil bailleur léger peut suffire. MyGestia vise surtout les portefeuilles multi-lots, SCI, holdings, foncières privées et équipes qui doivent consolider location, banque, comptabilité et reporting.</p>
            </div>
            <div>
              <p className="font-bold text-base">Comment fonctionne l&apos;assistant IA ?</p>
              <p className="text-muted-foreground mt-2">L&apos;assistant IA (plan Enterprise) comprend un chatbot conversationnel pour répondre à vos questions, la génération automatique de courriers professionnels et la prédiction des risques d&apos;impayés basée sur l&apos;historique de paiement.</p>
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
