import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo";

import { APP_NAME } from "@/lib/constants";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";

export const metadata = publicPageMetadata({
  title: "Conditions générales de vente",
  description:
    "Conditions générales de vente des abonnements MyGestia (Starter, Pro, Enterprise) : tarifs, essai gratuit de 14 jours, paiement, résiliation et changement d'offre.",
  path: "/cgv",
});

export default function CGVPage() {
  return (
    <SiteVitrine>
      <Navbar />

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-2">Conditions Générales de Vente</h1>
        <p className="text-muted-foreground mb-8">Dernière mise à jour : 1er avril 2026</p>

        <div className="space-y-8 text-sm leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold mb-4">1. Objet</h2>
            <p className="text-muted-foreground">
              Les présentes Conditions Générales de Vente (CGV) régissent les conditions de souscription et d&apos;utilisation des abonnements au service {APP_NAME}, plateforme SaaS de gestion immobilière éditée par la société dont les coordonnées figurent dans les <Link href="/mentions-legales" className="underline">mentions légales</Link>.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">2. Description des offres</h2>
            <p className="text-muted-foreground mb-3">Le Service est proposé sous forme d&apos;abonnements avec trois niveaux de fonctionnalités :</p>
            <div className="space-y-4">
              <div className="border rounded-lg p-4">
                <h3 className="font-semibold mb-2">Starter</h3>
                <p className="text-muted-foreground">Gestion de patrimoine, baux et locataires, facturation, tableau de bord et dataroom avec invitations. Jusqu&apos;à 20 lots, 1 société, 2 utilisateurs.</p>
              </div>
              <div className="border rounded-lg p-4">
                <h3 className="font-semibold mb-2">Pro</h3>
                <p className="text-muted-foreground">Toutes les fonctionnalités Starter, plus la comptabilité complète, connexion bancaire, relances automatiques, export FEC, portail locataire et dataroom avancée (signature de confidentialité par code, lecture protégée). Jusqu&apos;à 50 lots, 3 sociétés, 5 utilisateurs.</p>
              </div>
              <div className="border rounded-lg p-4">
                <h3 className="font-semibold mb-2">Enterprise</h3>
                <p className="text-muted-foreground">Toutes les fonctionnalités Pro, plus lots et sociétés illimités, signature électronique, dataroom investisseurs (indicateurs financiers et comparaison des offres), import IA de documents, fonctionnalités d&apos;intelligence artificielle (analyse de documents, génération de courriers, prédiction de paiements, évaluation patrimoniale), support prioritaire et accès API.</p>
              </div>
            </div>
            <p className="text-muted-foreground mt-3">
              Les tarifs en vigueur sont affichés sur la <Link href="/pricing" className="underline">page de tarification</Link> et peuvent être modifiés. Toute modification tarifaire sera notifiée 30 jours avant son application aux abonnés existants.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">3. Commande et souscription</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>La souscription s&apos;effectue en ligne via le Service. L&apos;Utilisateur choisit son offre, renseigne ses informations de facturation et procède au paiement par carte bancaire.</p>
              <p>La souscription est effective dès la confirmation du paiement. Un email de confirmation est envoyé à l&apos;adresse de facturation.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">4. Tarifs et modalités de paiement</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Les prix sont indiqués en euros hors taxes (HT). La TVA applicable est ajoutée au moment de la facturation selon la réglementation en vigueur.</p>
              <p>Le paiement s&apos;effectue par carte bancaire via la plateforme sécurisée Stripe. Les paiements sont prélevés automatiquement à chaque échéance (mensuelle ou annuelle selon le choix de l&apos;Utilisateur).</p>
              <p>En cas de défaut de paiement, l&apos;accès au Service pourra être suspendu après une relance restée sans effet pendant 15 jours. Les données sont conservées pendant 90 jours après suspension, après quoi elles pourront être supprimées.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">5. Période d&apos;essai gratuite</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Chaque nouvelle inscription bénéficie d&apos;une période d&apos;essai gratuite de 14 jours, donnant accès aux fonctionnalités de l&apos;offre choisie lors de l&apos;inscription. Pendant l&apos;essai, les quotas d&apos;utilisation de l&apos;intelligence artificielle et d&apos;envoi d&apos;e-mails sont réduits par rapport à l&apos;offre payante.</p>
              <p>L&apos;essai est sans carte bancaire : aucun moyen de paiement n&apos;est demandé, aucun prélèvement automatique n&apos;a lieu à l&apos;issue de la période d&apos;essai et aucun abonnement n&apos;est activé sans souscription expresse de l&apos;Utilisateur. Pour continuer après l&apos;essai, l&apos;Utilisateur souscrit l&apos;offre de son choix depuis son espace.</p>
              <p>À défaut de souscription, le compte passe en lecture seule à l&apos;issue de l&apos;essai et les données sont conservées 30 jours, pendant lesquels l&apos;Utilisateur peut souscrire ou exporter ses données. Passé ce délai, les données pourront être supprimées.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">6. Droit de rétractation</h2>
            <p className="text-muted-foreground">
              Conformément à l&apos;article L221-28 du Code de la consommation, le droit de rétractation ne s&apos;applique pas aux contrats de fourniture de contenu numérique non fourni sur support matériel dont l&apos;exécution à commencé avec l&apos;accord du consommateur. Toutefois, l&apos;Éditeur accorde un délai de rétractation de 14 jours à compter de la souscription (hors période d&apos;essai). Le remboursement sera effectué dans les 14 jours suivant la demande.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Durée et renouvellement</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Les abonnements sont souscrits pour une durée mensuelle ou annuelle au choix de l&apos;Utilisateur. Ils sont renouvelés automatiquement à chaque échéance, sauf résiliation par l&apos;Utilisateur.</p>
              <p>L&apos;abonnement annuel bénéficie d&apos;une remise par rapport à l&apos;abonnement mensuel. Le tarif est indiqué sur la page de tarification.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Résiliation</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>L&apos;Utilisateur peut résilier son abonnement à tout moment depuis son espace de gestion de facturation. La résiliation prend effet à la fin de la période en cours (mensuelle ou annuelle).</p>
              <p>Aucun remboursement au prorata ne sera accordé pour la période restante, sauf dans le cadre du droit de rétractation prévu à l&apos;article 6.</p>
              <p>Après résiliation, l&apos;Utilisateur conserve un accès en lecture seule à ses données pendant 30 jours, durant lesquels il peut exporter ses données. Passe ce délai, les données pourront être supprimées.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">9. Changement d&apos;offre</h2>
            <div className="space-y-3 text-muted-foreground">
              <p><strong>Upgrade :</strong> Le passage à une offre supérieure prend effet immédiatement. Le montant restant de la période en cours est crédité au prorata sur la nouvelle offre.</p>
              <p><strong>Downgrade :</strong> Le passage à une offre inférieure prend effet à la fin de la période en cours. L&apos;Utilisateur doit s&apos;assurer que son utilisation est compatible avec les limites de la nouvelle offre.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">10. Garanties et limitations</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>L&apos;Éditeur s&apos;engage à fournir le Service avec un taux de disponibilité cible de 99,5% (hors maintenance planifiée). Les maintenances planifiées sont notifiées 48 heures à l&apos;avance.</p>
              <p>Le Service est fourni &quot;en l&apos;état&quot;. L&apos;Éditeur ne garantit pas que le Service répondra à l&apos;ensemble des besoins spécifiques de l&apos;Utilisateur.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">11. Force majeure</h2>
            <p className="text-muted-foreground">
              L&apos;Éditeur ne saurait être tenu responsable de l&apos;inexécution de ses obligations en cas de force majeure au sens de l&apos;article 1218 du Code civil, incluant notamment les catastrophes naturelles, pannes généralisées des réseaux de télécommunication, cyberattaques d&apos;ampleur exceptionnelle et décisions gouvernementales empêchant l&apos;exécution du Service.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">12. Fonctionnalités d&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>
                Le plan Enterprise inclut des fonctionnalités d&apos;intelligence artificielle (IA) alimentées par l&apos;API Claude d&apos;Anthropic. Ces fonctionnalités sont optionnelles et comprennent :
              </p>
              <ul className="list-disc pl-6 space-y-1">
                <li>Analyse automatique de documents (classification, extraction de résumé et de métadonnées)</li>
                <li>Génération assistée de courriers et de lettres</li>
                <li>Prédiction de paiements et analyse de risques locatifs</li>
                <li>Évaluation patrimoniale assistée (estimation de loyers, valeur vénale, analyse SWOT)</li>
              </ul>
              <p><strong className="text-foreground">Tarification :</strong> les fonctionnalités IA sont incluses dans l&apos;abonnement Enterprise sans coût supplémentaire. L&apos;Éditeur se réserve le droit d&apos;introduire des limites d&apos;utilisation (nombre de requêtes par mois) ou une tarification spécifique à l&apos;usage, avec un préavis de 30 jours.</p>
              <p><strong className="text-foreground">Disponibilité :</strong> les fonctionnalités IA dépendent de la disponibilité du fournisseur tiers (Anthropic). L&apos;Éditeur ne garantit pas une disponibilité ininterrompue de ces fonctionnalités et ne saurait être tenu responsable des interruptions liées au fournisseur IA.</p>
              <p><strong className="text-foreground">Limitations :</strong> les résultats générés par l&apos;IA sont fournis &quot;en l&apos;état&quot;, à titre informatif, et ne se substituent pas à l&apos;expertise humaine. L&apos;Éditeur ne garantit pas l&apos;exactitude, l&apos;exhaustivité ou la pertinence des résultats de l&apos;IA.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">13. Loi applicable</h2>
            <p className="text-muted-foreground">
              Les présentes CGV sont soumises au droit français. Tout litige sera soumis à la compétence exclusive des tribunaux de Paris, sous réserve des règles impératives de compétence applicables aux consommateurs.
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/cgu" className="hover:underline">Conditions Générales d&apos;Utilisation</Link>
          <Link href="/dpa" className="hover:underline">Accord de traitement des données</Link>
          <Link href="/politique-confidentialite" className="hover:underline">Politique de confidentialité</Link>
          <Link href="/mentions-legales" className="hover:underline">Mentions légales</Link>
        </div>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
