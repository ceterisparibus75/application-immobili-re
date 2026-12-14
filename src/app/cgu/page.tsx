import { Building2 } from "lucide-react";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo";

import { APP_NAME } from "@/lib/constants";

export const metadata = publicPageMetadata({
  title: "Conditions générales d'utilisation",
  description:
    "Conditions générales d'utilisation de MyGestia, logiciel de gestion locative et de pilotage immobilier : accès au service, obligations, données et responsabilités.",
  path: "/cgu",
});

export default function CGUPage() {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2">
            <Building2 className="h-6 w-6 text-primary" />
            <span className="font-bold text-lg">{APP_NAME}</span>
          </Link>
          <nav className="flex items-center gap-6 text-sm">
            <Link href="/cgv" className="text-muted-foreground hover:text-foreground">CGV</Link>
            <Link href="/mentions-legales" className="text-muted-foreground hover:text-foreground">Mentions légales</Link>
          </nav>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-2">Conditions Générales d&apos;Utilisation</h1>
        <p className="text-muted-foreground mb-8">Dernière mise à jour : 1er avril 2026</p>

        <div className="space-y-8 text-sm leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold mb-4">1. Définitions</h2>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li><strong>Service</strong> : la plateforme SaaS {APP_NAME} de gestion immobilière, accessible via navigateur web.</li>
              <li><strong>Éditeur</strong> : la société éditrice du Service, dont les coordonnées figurent dans les <Link href="/mentions-legales" className="underline">mentions légales</Link>.</li>
              <li><strong>Utilisateur</strong> : toute personne physique disposant d&apos;un compte sur le Service.</li>
              <li><strong>Société</strong> : l&apos;entité juridique (SCI, SARL, etc.) créée par l&apos;Utilisateur dans le Service pour gérer son patrimoine immobilier.</li>
              <li><strong>Locataire</strong> : la personne physique ou morale dont les données sont enregistrées dans le Service dans le cadre d&apos;un bail.</li>
              <li><strong>Contenu</strong> : l&apos;ensemble des données, documents, fichiers et informations saisis ou importés par l&apos;Utilisateur.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">2. Objet du Service</h2>
            <p className="text-muted-foreground">
              {APP_NAME} est une solution SaaS destinée aux gestionnaires de biens immobiliers. Le Service permet notamment la gestion du patrimoine (immeubles, lots), des baux et locataires, de la facturation et des paiements, de la comptabilité, de la connexion bancaire, de la génération de documents (quittances, factures, relances) et du suivi réglementaire (diagnostics, charges, indices).
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">3. Conditions d&apos;accès et d&apos;inscription</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>L&apos;accès au Service nécessite la création d&apos;un compte utilisateur avec une adresse email valide et un mot de passe sécurisé. L&apos;Utilisateur garantit l&apos;exactitude des informations fournies.</p>
              <p>L&apos;Utilisateur est responsable de la confidentialité de ses identifiants de connexion. Toute utilisation du Service réalisée avec ses identifiants est réputée effectuée par l&apos;Utilisateur lui-même.</p>
              <p>L&apos;Éditeur recommande l&apos;activation de l&apos;authentification à deux facteurs (2FA) pour renforcer la sécurité du compte.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">4. Obligations de l&apos;Utilisateur</h2>
            <p className="text-muted-foreground mb-3">L&apos;Utilisateur s&apos;engage à :</p>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>Utiliser le Service conformément à sa destination et aux lois en vigueur.</li>
              <li>Ne pas tenter d&apos;accéder à des données ne lui appartenant pas.</li>
              <li>Ne pas perturber le fonctionnement du Service par des actions automatisées non autorisées.</li>
              <li>Respecter la réglementation RGPD applicable aux données personnelles de ses locataires.</li>
              <li>Maintenir à jour les informations relatives à sa Société et à ses baux.</li>
              <li>Ne pas revendre ou sous-licencier l&apos;accès au Service sans accord écrit de l&apos;Éditeur.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">5. Propriété intellectuelle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Le Service, son interface, son code source, ses algorithmes, sa documentation et ses bases de données sont la propriété exclusive de l&apos;Éditeur et sont protégés par les lois relatives à la propriété intellectuelle.</p>
              <p>L&apos;Utilisateur conserve la propriété intégrale de son Contenu. L&apos;Éditeur ne revendique aucun droit sur les données saisies par l&apos;Utilisateur.</p>
              <p>L&apos;Utilisateur accorde à l&apos;Éditeur une licence limitée d&apos;utilisation de son Contenu, exclusivement pour le fonctionnement technique du Service (stockage, affichage, sauvegarde, traitement).</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">6. Responsabilité et limitations</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>L&apos;Éditeur s&apos;engage à fournir le Service avec diligence, selon une obligation de moyens. Le Service est fourni &quot;en l&apos;état&quot;.</p>
              <p>L&apos;Éditeur ne saurait être tenu responsable :</p>
              <ul className="list-disc pl-6 space-y-1">
                <li>Des dommages indirects, y compris la perte de chiffre d&apos;affaires, de données ou d&apos;opportunités.</li>
                <li>Des interruptions temporaires du Service pour maintenance ou mise à jour.</li>
                <li>De l&apos;inexactitude, de l&apos;incomplétude ou de la non-conformité des données saisies, importées, synchronisées ou transmises par l&apos;Utilisateur.</li>
                <li>Des dysfonctionnements liés aux services tiers (hébergement, paiement, email).</li>
              </ul>
              <p>
                L&apos;Utilisateur demeure seul responsable de la fiabilité, de
                l&apos;exactitude, de l&apos;exhaustivité et de la conformité comptable,
                fiscale et juridique des informations qu&apos;il saisit ou importé
                dans le Service, notamment les écritures comptables, grands
                livres, fichiers, documents justificatifs, données locatives et
                données financières. Les fonctions d&apos;import, d&apos;export, de
                rapprochement, de lettrage, de révision, de contrôle ou
                d&apos;assistance proposées par le Service constituent des outils
                d&apos;aide à la gestion et ne se substituent pas aux contrôles,
                validations et diligences de l&apos;Utilisateur ou de ses conseils
                professionnels.
              </p>
              <p>En tout état de cause, la responsabilité de l&apos;Éditeur est limitée au montant des sommes effectivement versées par l&apos;Utilisateur au cours des 12 derniers mois.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Données personnelles</h2>
            <p className="text-muted-foreground">
              Le traitement des données personnelles est régi par notre <Link href="/politique-confidentialite" className="underline">Politique de confidentialité</Link> et notre <Link href="/dpa" className="underline">Accord de traitement des données (DPA)</Link>. L&apos;Utilisateur, en tant que responsable de traitement des données de ses locataires, est tenu de respecter le RGPD dans l&apos;utilisation du Service.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Durée et résiliation</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Les présentes CGU s&apos;appliquent pendant toute la durée d&apos;utilisation du Service par l&apos;Utilisateur.</p>
              <p>L&apos;Utilisateur peut résilier son compte à tout moment depuis les paramètres de son espace. La résiliation entraîne la suppression du compte après un délai de 30 jours, pendant lequel l&apos;Utilisateur peut exporter ses données.</p>
              <p>L&apos;Éditeur se réserve le droit de suspendre ou supprimer un compte en cas de violation des présentes CGU, après mise en demeure restée sans effet pendant 15 jours.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">9. Modifications des CGU</h2>
            <p className="text-muted-foreground">
              L&apos;Éditeur se réserve le droit de modifier les présentes CGU. Les Utilisateurs seront informés par email ou notification dans le Service au moins 30 jours avant l&apos;entrée en vigueur des modifications. La poursuite de l&apos;utilisation du Service après cette date vaut acceptation des nouvelles CGU.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">10. Fonctionnalités d&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>
                Le Service intégré des fonctionnalités optionnelles d&apos;intelligence artificielle (IA), accessibles exclusivement avec le plan ENTERPRISE. Ces fonctionnalités comprennent :
              </p>
              <ul className="list-disc pl-6 space-y-2">
                <li><strong className="text-foreground">Analyse de documents</strong> : classification automatique, extraction de résumé, identification de tags et de catégorie (bail, avenant, quittance, facture, diagnostic, assurance, titre de propriété, contrat, état des lieux).</li>
                <li><strong className="text-foreground">Génération de courriers</strong> : rédaction assistée de lettres et de courriers à destination des locataires ou partenaires.</li>
                <li><strong className="text-foreground">Prédiction de paiements</strong> : analyse du comportement de paiement des locataires et estimation des risques d&apos;impayés.</li>
                <li><strong className="text-foreground">Évaluation patrimoniale</strong> : estimation de loyers et de valeur vénale, analyse SWOT, score de confiance, comparables de marché.</li>
              </ul>
              <p><strong className="text-foreground">Fournisseur IA :</strong> ces fonctionnalités utilisent l&apos;API Claude d&apos;Anthropic (États-Unis). Les données sont traitées conformément à la politique commerciale d&apos;Anthropic et ne sont <strong>pas utilisées pour entraîner leurs modèles</strong>.</p>
              <p><strong className="text-foreground">Résultats indicatifs :</strong> les analyses, prédictions et évaluations générées par l&apos;IA sont fournies à titre informatif uniquement. Elles ne constituent ni un conseil juridique, ni un conseil financier, ni une expertise immobilière. L&apos;Utilisateur reste seul responsable des décisions prises sur la base de ces résultats.</p>
              <p><strong className="text-foreground">Caractère facultatif :</strong> l&apos;Utilisateur n&apos;est pas tenu d&apos;utiliser les fonctionnalités IA. Leur non-utilisation n&apos;affecte pas le fonctionnement des autres modules du Service. L&apos;Utilisateur peut exercer son droit d&apos;opposition au traitement IA à tout moment en contactant <strong className="text-foreground">contact@mygestia.immo</strong>.</p>
              <p><strong className="text-foreground">Conservation des données IA :</strong> les requêtes et conversations IA ne sont pas conservées côté serveur après le traitement. Seuls les résultats structures (résumé, tags, catégorie, score) sont stockés dans la base de données du Service.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">11. Loi applicable et juridiction</h2>
            <p className="text-muted-foreground">
              Les présentes CGU sont régies par le droit français. En cas de litige, les parties s&apos;engagent à rechercher une solution amiable. À défaut, les tribunaux compétents de Paris seront seuls compétents.
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t text-xs text-muted-foreground flex gap-4">
          <Link href="/cgv" className="hover:underline">Conditions Générales de Vente</Link>
          <Link href="/dpa" className="hover:underline">Accord de traitement des données</Link>
          <Link href="/politique-confidentialite" className="hover:underline">Politique de confidentialité</Link>
          <Link href="/mentions-legales" className="hover:underline">Mentions légales</Link>
        </div>
      </main>
    </div>
  );
}
