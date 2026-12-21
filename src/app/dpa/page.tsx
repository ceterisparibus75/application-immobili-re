import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo";

import { APP_NAME } from "@/lib/constants";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";

export const metadata = publicPageMetadata({
  title: "Accord de traitement des données (DPA)",
  description:
    "Accord de traitement des données personnelles (article 28 du RGPD) entre MyGestia et ses clients : mesures de sécurité, sous-traitants ultérieurs et transferts.",
  path: "/dpa",
});

export default function DPAPage() {
  return (
    <SiteVitrine>
      <Navbar />

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-2">Accord de Traitement des Données (DPA)</h1>
        <p className="text-muted-foreground mb-2">Data Processing Agreement — Article 28 du RGPD</p>
        <p className="text-muted-foreground mb-8">Dernière mise à jour : 21 décembre 2026</p>

        <div className="space-y-8 text-sm leading-relaxed">
          <section>
            <h2 className="text-xl font-semibold mb-4">1. Objet</h2>
            <p className="text-muted-foreground">
              Le présent accord définit les conditions dans lesquelles l&apos;Éditeur du service {APP_NAME} (ci-après &quot;le Sous-traitant&quot;) traite des données à caractère personnel pour le compte du Client (ci-après &quot;le Responsable de traitement&quot;), conformément à l&apos;article 28 du Règlement Général sur la Protection des Données (RGPD - Règlement UE 2016/679).
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">2. Rôles et responsabilités</h2>
            <div className="space-y-3 text-muted-foreground">
              <p><strong>Responsable de traitement :</strong> le Client, utilisateur du service {APP_NAME}, qui détermine les finalités et les moyens du traitement des données de ses locataires, copropriétaires et partenaires commerciaux.</p>
              <p><strong>Sous-traitant :</strong> l&apos;Éditeur du service {APP_NAME}, qui traite les données personnelles uniquement pour le compte et sur instruction du Responsable de traitement, dans le cadre de la fourniture du Service.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">3. Finalités du traitement</h2>
            <p className="text-muted-foreground mb-3">Les données personnelles sont traitées exclusivement pour les finalités suivantes :</p>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li>Gestion du patrimoine immobilier (immeubles, lots, diagnostics)</li>
              <li>Gestion des baux et de la relation locataire</li>
              <li>Facturation, quittancement et suivi des paiements</li>
              <li>Comptabilité et reporting financier</li>
              <li>Connexion bancaire et rapprochement des transactions</li>
              <li>Envoi de communications (relances, notifications, documents)</li>
              <li>Génération de documents (factures, quittances, lettres)</li>
              <li>Conformité réglementaire (diagnostics, indices, charges)</li>
              <li>Analyse automatique de documents par intelligence artificielle (plan Enterprise uniquement)</li>
              <li>Génération assistée de courriers par intelligence artificielle (plan Enterprise uniquement)</li>
              <li>Prédiction de paiements et évaluation patrimoniale par intelligence artificielle (plan Enterprise uniquement)</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">4. Catégories de données traitées</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-muted-foreground border-collapse">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 pr-4 font-semibold">Catégorie</th>
                    <th className="text-left py-2 font-semibold">Données concernées</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="py-2 pr-4">Locataires</td>
                    <td className="py-2">Nom, prénom, adresse, email, téléphone, date de naissance, lieu de naissance, nationalité, profession, situation familiale</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Baux</td>
                    <td className="py-2">Dates de début/fin, montant du loyer, dépôt de garantie, conditions particulières</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Paiements</td>
                    <td className="py-2">Montants, dates, références bancaires, historique de paiement</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Documents</td>
                    <td className="py-2">Pièces d&apos;identité, justificatifs, contrats, états des lieux</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Données bancaires</td>
                    <td className="py-2">IBAN, BIC (chiffrés AES-256-GCM)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Utilisateurs</td>
                    <td className="py-2">Nom, email, mot de passe (haché bcrypt), adresse IP de connexion</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">5. Durées de conservation</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-muted-foreground border-collapse">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 pr-4 font-semibold">Catégorie</th>
                    <th className="text-left py-2 font-semibold">Durée</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="py-2 pr-4">Locataire avec bail actif</td>
                    <td className="py-2">Durée du bail + conservation légale</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Locataire archive</td>
                    <td className="py-2">5 ans après la fin du dernier bail</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Documents d&apos;identité</td>
                    <td className="py-2">3 ans après la fin de la relation contractuelle</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Données bancaires</td>
                    <td className="py-2">10 ans (obligation légale comptable)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Journaux d&apos;audit</td>
                    <td className="py-2">1 an</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Consentements</td>
                    <td className="py-2">3 ans après révocation</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Requêtes et conversations IA</td>
                    <td className="py-2">Non conservées côté serveur (traitement en temps réel uniquement)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Résultats d&apos;analyse IA</td>
                    <td className="py-2">Durée de conservation du document ou de l&apos;entité associée</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">6. Mesures de sécurité</h2>
            <p className="text-muted-foreground mb-3">Le Sous-traitant met en œuvre les mesures techniques et organisationnelles suivantes :</p>
            <ul className="list-disc pl-6 space-y-2 text-muted-foreground">
              <li><strong>Chiffrement :</strong> AES-256-GCM pour les données bancaires sensibles (IBAN, BIC), bcrypt pour les mots de passe, TLS 1.3 pour les communications.</li>
              <li><strong>Contrôle d&apos;accès :</strong> authentification par identifiants avec option 2FA (TOTP), RBAC à 5 niveaux (Super Admin, Admin Société, Gestionnaire, Comptable, Lecture seule).</li>
              <li><strong>Sécurité applicative :</strong> verrouillage de compte après 5 tentatives échouées, rate limiting sur les endpoints sensibles, Content Security Policy (CSP) avec nonce, HSTS, X-Frame-Options DENY.</li>
              <li><strong>Journalisation :</strong> audit log de toutes les opérations sensibles (création, modification, suppression, accès aux données), conservé 1 an.</li>
              <li><strong>Isolation :</strong> architecture multi-tenant avec scoping strict par société (societyId) sur toutes les requêtes base de données.</li>
              <li><strong>Sauvegardes :</strong> sauvegardes automatiques quotidiennes de la base de données via l&apos;hébergeur (Supabase/PostgreSQL).</li>
              <li><strong>Vérification des fichiers :</strong> validation des types MIME par magic bytes avant tout upload.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Sous-traitants ultérieurs</h2>
            <p className="text-muted-foreground mb-3">Le Sous-traitant fait appel aux sous-traitants ultérieurs suivants, autorisés par le Responsable de traitement :</p>
            <div className="overflow-x-auto">
              <table className="w-full text-muted-foreground border-collapse">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 pr-4 font-semibold">Sous-traitant</th>
                    <th className="text-left py-2 pr-4 font-semibold">Finalité</th>
                    <th className="text-left py-2 font-semibold">Localisation</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="py-2 pr-4">Supabase (PostgreSQL)</td>
                    <td className="py-2 pr-4">Hébergement base de données et stockage fichiers</td>
                    <td className="py-2">UE (Irlande)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Vercel</td>
                    <td className="py-2 pr-4">Hébergement de l&apos;application</td>
                    <td className="py-2">UE (Irlande) pour les traitements ; réseau mondial pour la diffusion des fichiers statiques</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Stripe</td>
                    <td className="py-2 pr-4">Traitement des paiements (abonnements)</td>
                    <td className="py-2">UE / US (clauses contractuelles types)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Resend</td>
                    <td className="py-2 pr-4">Envoi d&apos;emails transactionnels</td>
                    <td className="py-2">US (clauses contractuelles types)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Sentry</td>
                    <td className="py-2 pr-4">Suivi des erreurs de l’application</td>
                    <td className="py-2">Union européenne (région de stockage des événements)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Upstash</td>
                    <td className="py-2 pr-4">Cache et limitation des requêtes (Redis)</td>
                    <td className="py-2">Londres, Royaume-Uni (région principale AWS eu-west-2)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Anthropic</td>
                    <td className="py-2 pr-4">Intelligence artificielle — lecture des documents déposés (toutes offres), lecture des relevés bancaires, factures fournisseurs et comptes rendus importés, assistant, génération de courriers, prédiction des risques d&apos;impayés, évaluation patrimoniale</td>
                    <td className="py-2">US (clauses contractuelles types)</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">OpenAI</td>
                    <td className="py-2 pr-4">Intelligence artificielle — évaluation patrimoniale, en complément d&apos;Anthropic, uniquement lorsque ce service est activé</td>
                    <td className="py-2">US (clauses contractuelles types)</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground mt-3">
              Le Sous-traitant informera le Responsable de traitement de tout changement dans la liste des sous-traitants ultérieurs au moins 30 jours avant la mise en œuvre, laissant au Responsable de traitement la possibilité de s&apos;y opposer.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Transferts internationaux</h2>
            <p className="text-muted-foreground">
              La région de stockage des événements Sentry est située dans l’Union européenne. Upstash Redis utilise une région principale à Londres, au Royaume-Uni, hors de l’Union européenne. Ces régions décrivent le stockage configuré. Les traitements annexes, notamment l’assistance technique, peuvent avoir lieu dans d’autres pays.
            </p>
            <p className="mt-2 text-muted-foreground">
              Lorsque des transferts vers des pays tiers sont nécessaires (sous-traitants localisés aux États-Unis), ils sont encadrés par des clauses contractuelles types (CCT) approuvées par la Commission Européenne, conformément à l&apos;article 46 du RGPD.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">9. Droits des personnes concernées</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Le Sous-traitant assiste le Responsable de traitement dans l&apos;exercice des droits des personnes concernées :</p>
              <ul className="list-disc pl-6 space-y-1">
                <li><strong>Droit d&apos;accès :</strong> export des données depuis l&apos;interface du Service (module RGPD).</li>
                <li><strong>Droit de rectification :</strong> modification des données via l&apos;interface de gestion.</li>
                <li><strong>Droit à l&apos;effacement :</strong> anonymisation des données via le module RGPD, dans le respect des obligations légales de conservation.</li>
                <li><strong>Droit à la portabilité :</strong> export des données au format structure (CSV, JSON).</li>
                <li><strong>Droit d&apos;opposition et limitation :</strong> désactivation du traitement via le module de consentement.</li>
              </ul>
              <p>Le Responsable de traitement peut gérer ces demandes via le module RGPD intégré au Service (menu Administration &gt; RGPD).</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">10. Notification des violations</h2>
            <p className="text-muted-foreground">
              En cas de violation de données à caractère personnel, le Sous-traitant notifiera le Responsable de traitement dans un délai maximum de 48 heures après en avoir pris connaissance, en fournissant toutes les informations nécessaires pour permettre au Responsable de traitement de notifier l&apos;autorité de contrôle (CNIL) dans le délai légal de 72 heures.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">11. Audit</h2>
            <p className="text-muted-foreground">
              Le Responsable de traitement peut réaliser ou faire réaliser des audits de conformité, sous réserve d&apos;un préavis de 30 jours et d&apos;un accord de confidentialité. Le Sous-traitant met à disposition les journaux d&apos;audit et les informations nécessaires pour démontrer sa conformité au RGPD.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">12. Sort des données en fin de contrat</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>À la fin du contrat, le Sous-traitant :</p>
              <ul className="list-disc pl-6 space-y-1">
                <li>Met à disposition un export complet des données pendant 30 jours.</li>
                <li>Supprime l&apos;ensemble des données personnelles à l&apos;issue de ce délai, sauf obligation légale de conservation.</li>
                <li>Fournit un certificat de suppression sur demande.</li>
              </ul>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">13. Traitements liés à l&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Le Service intègre des fonctionnalités d&apos;intelligence artificielle (IA) faisant appel au sous-traitant Anthropic (API Claude), et, pour l&apos;évaluation patrimoniale lorsqu&apos;il est activé, à OpenAI. La lecture automatique des documents déposés est active pour toutes les offres ; les autres fonctionnalités ne sont utilisées que sur action de l&apos;Utilisateur, certaines étant réservées à l&apos;offre Enterprise.</p>
              <p><strong className="text-foreground">Données transmises :</strong> conformément au principe de minimisation (article 5.1.c du RGPD), seules les données strictement nécessaires sont transmises à Anthropic pour chaque traitement. Selon la fonctionnalité :</p>
              <ul className="list-disc pl-6 space-y-1">
                <li>Lecture de documents (documents déposés, relevés bancaires, factures fournisseurs, comptes rendus de gestion, baux importés) : contenu du document, qui peut comporter des données personnelles (noms, adresses, coordonnées bancaires)</li>
                <li>Assistant : nom des locataires, nom et ville des immeubles, montants dus et récents règlements de la société active (ni IBAN, ni courriel, ni téléphone, ni adresse complète)</li>
                <li>Génération de courriers : informations contextuelles du bail et du locataire nécessaires à la rédaction</li>
                <li>Prédiction des risques d&apos;impayés : historique de paiement pseudonymisé (ni nom du locataire, ni lot)</li>
                <li>Évaluation patrimoniale : données de l&apos;immeuble et des lots (adresse, surface, type), baux en cours (loyers, dates, type de bail, raison sociale d&apos;un locataire personne morale — jamais le nom d&apos;une personne physique), charges, travaux, emprunts et données de marché</li>
              </ul>
              <p><strong className="text-foreground">Pas d&apos;entraînement :</strong> conformément aux conditions d&apos;utilisation commerciales d&apos;Anthropic (API Terms of Service), les données transmises via l&apos;API ne sont pas utilisées pour entraîner, améliorer ou affiner les modèles d&apos;IA d&apos;Anthropic.</p>
              <p><strong className="text-foreground">Conservation IA :</strong> les requêtes et réponses IA ne sont pas conservées côté serveur {APP_NAME} après le traitement. Seuls les résultats structures (résumé, tags, catégorie, score de confiance) sont stockés dans la base de données du Service. Anthropic peut conserver temporairement les logs de requêtes conformément à sa politique de rétention (30 jours maximum pour les API commerciales), exclusivement à des fins de détection d&apos;abus et de sécurité.</p>
              <p><strong className="text-foreground">Transferts internationaux :</strong> les données transmises à Anthropic font l&apos;objet d&apos;un transfert vers les États-Unis, encadre par des clauses contractuelles types (CCT) conformément à l&apos;article 46 du RGPD.</p>
              <p><strong className="text-foreground">Droit d&apos;opposition :</strong> le Responsable de traitement peut à tout moment désactiver les fonctionnalités IA pour sa société (Paramètres › Intelligence artificielle, réservé à un administrateur de la société) : aucune donnée de la société n&apos;est alors envoyée à un fournisseur d&apos;IA, lecture automatique des documents comprise. Les personnes concernées (locataires) peuvent exercer leur droit d&apos;opposition au traitement IA via le Responsable de traitement ou directement auprès du Sous-traitant à contact@mygestia.immo.</p>
              <p><strong className="text-foreground">Analyse d&apos;impact (AIPD) :</strong> une analyse d&apos;impact relative à la protection des données à été réalisée pour les traitements IA conformément à l&apos;article 35 du RGPD. Cette analyse est disponible sur demande auprès du Sous-traitant.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">14. Durée</h2>
            <p className="text-muted-foreground">
              Le présent accord est conclu pour la durée de la relation contractuelle entre le Responsable de traitement et le Sous-traitant. Il prend fin automatiquement lors de la résiliation de l&apos;abonnement au Service, sous réserve des obligations de conservation légales.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">15. Loi applicable</h2>
            <p className="text-muted-foreground">
              Le présent accord est régi par le droit français et le RGPD. En cas de litige relatif à l&apos;interprétation ou l&apos;exécution du présent accord, les tribunaux compétents de Paris seront seuls compétents.
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/cgu" className="hover:underline">Conditions Générales d&apos;Utilisation</Link>
          <Link href="/cgv" className="hover:underline">Conditions Générales de Vente</Link>
          <Link href="/politique-confidentialite" className="hover:underline">Politique de confidentialité</Link>
          <Link href="/mentions-legales" className="hover:underline">Mentions légales</Link>
        </div>
      </main>

      <Footer />
    </SiteVitrine>
  );
}
