import { PUBLISHER, PUBLISHER_LEGAL_IDENTITY, publicPageMetadata } from "@/lib/seo";
import { Navbar } from "@/components/landing/navbar";
import { Footer } from "@/components/landing/footer";
import { SiteVitrine } from "@/components/landing/site-vitrine";
import { ManageCookiesButton } from "@/components/landing/manage-cookies-button";

export const metadata = publicPageMetadata({
  title: "Politique de confidentialité",
  description:
    "Politique de confidentialité de MyGestia : données collectées, finalités, durées de conservation, cookies, fonctionnalités d'IA et exercice de vos droits RGPD.",
  path: "/politique-confidentialite",
});

export default function PolitiqueConfidentialitePage() {
  return (
    <SiteVitrine>
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="text-3xl font-bold mb-2">Politique de confidentialité</h1>
        <p className="text-sm text-muted-foreground mb-8">Dernière mise à jour : 20 décembre 2026</p>
        <div className="space-y-8 text-sm leading-relaxed">
          <section><h2 className="text-xl font-semibold mb-4">1. Responsable du traitement</h2><p className="text-muted-foreground">{PUBLISHER_LEGAL_IDENTITY} ({PUBLISHER.streetAddress}, {PUBLISHER.postalCode} {PUBLISHER.locality}), joignable à <strong className="text-foreground">{PUBLISHER.email}</strong>, est responsable du traitement de vos données personnelles.</p></section>
          <section><h2 className="text-xl font-semibold mb-4">2. Bases légales</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li><strong className="text-foreground">Exécution du contrat</strong> : gestion des baux, facturation</li><li><strong className="text-foreground">Obligation légale</strong> : conservation comptable 10 ans</li><li><strong className="text-foreground">Intérêt légitime</strong> : sécurité, logs audit</li></ul></section>
          <section><h2 className="text-xl font-semibold mb-4">3. Durées de conservation</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li>Locataire actif : durée de la relation</li><li>Locataire archivé : 5 ans après fin de bail</li><li>Documents identité : 3 ans après fin de relation</li><li>Données bancaires : 10 ans (obligation légale)</li><li>Logs audit : 1 an</li></ul></section>
          <section><h2 className="text-xl font-semibold mb-4">4. Vos droits (RGPD)</h2><ul className="list-disc pl-6 space-y-2 text-muted-foreground"><li><strong className="text-foreground">Accès</strong> : obtenir une copie de vos données</li><li><strong className="text-foreground">Rectification</strong> : corriger des données inexactes</li><li><strong className="text-foreground">Effacement</strong> : demander la suppression</li><li><strong className="text-foreground">Portabilité</strong> : recevoir vos données</li><li><strong className="text-foreground">Opposition</strong> : vous opposer à certains traitements</li></ul><p className="text-muted-foreground mt-3">Exercez vos droits à <strong className="text-foreground">contact@mygestia.immo</strong>. Réclamations possibles auprès de la CNIL (cnil.fr).</p></section>
          <section><h2 className="text-xl font-semibold mb-4">5. Sécurité</h2><p className="text-muted-foreground">Chiffrement AES-256-GCM, bcrypt + JWT, 2FA disponible, logs audit, RBAC.</p></section>
          <section>
            <h2 className="text-xl font-semibold mb-4">6. Cookies et traceurs</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Le site et l&apos;application n&apos;utilisent que les cookies et traceurs listés ci-dessous. Aucun cookie publicitaire.</p>
              <p><strong className="text-foreground">Strictement nécessaires</strong> (déposés sans consentement, indispensables au service) :</p>
              <ul className="list-disc pl-6 space-y-2">
                <li><strong className="text-foreground">__Host-authjs.csrf-token</strong> : protection contre la falsification de requêtes lors de la connexion ; supprimé à la fermeture du navigateur.</li>
                <li><strong className="text-foreground">__Secure-authjs.callback-url</strong> : page à rouvrir après la connexion ; supprimé à la fermeture du navigateur.</li>
                <li><strong className="text-foreground">__Secure-authjs.session-token</strong> : session de l&apos;application après connexion ; 24 heures.</li>
                <li><strong className="text-foreground">portal-token</strong> : session de l&apos;espace locataire ; 24 heures.</li>
                <li><strong className="text-foreground">active-society-id</strong> : société active choisie dans l&apos;application ; 12 mois.</li>
                <li><strong className="text-foreground">stripe-connect-nonce</strong> : vérification du retour lors du raccordement d&apos;un compte Stripe ; 10 minutes.</li>
                <li>Stockage local du navigateur : <strong className="text-foreground">cookie-consent</strong> (votre choix au bandeau de cookies) et <strong className="text-foreground">cookie-visitor-id</strong> (identifiant aléatoire joint à l&apos;enregistrement de ce choix, qui en garde la preuve), conservés jusqu&apos;à ce que vous effaciez les données du site ; <strong className="text-foreground">theme</strong> (thème clair ou sombre) ; brouillons de formulaires de l&apos;application (30 jours, sans données bancaires ni mots de passe).</li>
              </ul>
              <p><strong className="text-foreground">Soumis à votre consentement</strong> (chargés seulement après « Accepter » sur le bandeau de cookies) :</p>
              <ul className="list-disc pl-6 space-y-2">
                <li><strong className="text-foreground">Messagerie d&apos;assistance Zendesk</strong> : dépose le cookie <strong className="text-foreground">AWSALBCORS</strong> (domaine zopim.com, répartition de charge du service, 7 jours) et des éléments de stockage local (<strong className="text-foreground">ZD-suid</strong>, <strong className="text-foreground">ZD-buid</strong>, <strong className="text-foreground">ZD-store</strong>, <strong className="text-foreground">__zlcstore</strong>) qui conservent la conversation.</li>
                <li><strong className="text-foreground">Mesure d&apos;audience et de performance</strong> (Vercel Web Analytics et Speed Insights) : statistiques agrégées, sans cookie ni identifiant conservé sur votre appareil.</li>
              </ul>
              <p>Si vous refusez, aucun de ces outils n&apos;est chargé.</p>
              <p>
                <strong className="text-foreground">Revenir sur votre choix</strong> à tout moment :{" "}
                <ManageCookiesButton className="underline text-foreground" /> (aussi dans le pied de page de chaque page du site) rouvre le bandeau. Si vous retirez votre accord, la messagerie Zendesk est masquée tout de suite et n&apos;est plus chargée aux pages suivantes, et ce qu&apos;elle a écrit dans le stockage local de votre navigateur (ZD-…, __zlcstore) est effacé. Le cookie AWSALBCORS, déposé par Zendesk sur le domaine zopim.com, ne peut pas être effacé depuis notre site : il expire au bout de 7 jours, ou vous pouvez le supprimer dans les réglages de votre navigateur. La mesure d&apos;audience s&apos;arrête dès le retrait de votre accord.
              </p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">7. Traitements liés à l&apos;intelligence artificielle</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>
                Le Service comporte des fonctionnalités d&apos;intelligence artificielle. La lecture automatique des documents déposés (résumé, catégorie, mots-clés) est active pour toutes les offres. Les autres fonctionnalités ne sont utilisées que lorsque l&apos;Utilisateur les déclenche : lecture des relevés bancaires et des factures fournisseurs importés en PDF, lecture des comptes rendus de gestion d&apos;agence, import de baux en PDF, assistant, génération de courriers, prédiction des risques d&apos;impayés et évaluation patrimoniale ; certaines sont réservées à l&apos;offre Enterprise.
              </p>
              <p><strong className="text-foreground">Sous-traitants IA :</strong> ces traitements sont réalisés via l&apos;API Claude d&apos;Anthropic, PBC (San Francisco, CA, États-Unis). L&apos;évaluation patrimoniale peut aussi faire appel à OpenAI (États-Unis) lorsqu&apos;il est activé. Les transferts vers les États-Unis sont encadrés par des clauses contractuelles types (CCT) conformément à l&apos;article 46 du RGPD.</p>
              <p><strong className="text-foreground">Données transmises :</strong> seules les données strictement nécessaires au traitement demandé sont envoyées à l&apos;API Anthropic (principe de minimisation des données). Selon la fonctionnalité, cela peut inclure : le contenu des documents à analyser (qui peut comporter des données personnelles : noms, adresses, coordonnées bancaires figurant sur un relevé ou une facture fournisseur), le nom des locataires et les montants dus pour l&apos;assistant, les informations de bail et de paiement pour la prédiction des risques (transmises sans le nom du locataire ni le lot), les données patrimoniales pour les évaluations (immeuble, lots, loyers et baux, emprunts ; jamais le nom d&apos;un locataire personne physique).</p>
              <p><strong className="text-foreground">Pas d&apos;entraînement sur vos données :</strong> conformément aux conditions d&apos;utilisation commerciales d&apos;Anthropic, les données transmises via l&apos;API ne sont <strong>pas utilisées pour entraîner les modèles d&apos;IA</strong>.</p>
              <p><strong className="text-foreground">Conservation :</strong> les conversations et requêtes IA ne sont pas conservées côté serveur après le traitement. Aucun historique de conversation IA n&apos;est persiste dans notre base de données. Les résultats de l&apos;analyse (résumé, tags, catégorie) sont stockés en base de données, mais pas les échanges avec l&apos;API IA.</p>
              <p><strong className="text-foreground">Caractère facultatif :</strong> hormis la lecture automatique des documents déposés, les fonctionnalités IA ne sont utilisées que sur action de l&apos;Utilisateur. Un administrateur peut désactiver toute l&apos;IA pour sa société (Paramètres › Intelligence artificielle) : plus aucune donnée n&apos;est alors envoyée à un fournisseur d&apos;IA, sans impact sur les autres fonctionnalités du Service.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">8. Droits spécifiques liés à l&apos;IA (RGPD)</h2>
            <div className="space-y-3 text-muted-foreground">
              <p>Conformément au RGPD et au Règlement européen sur l&apos;intelligence artificielle (AI Act), vous disposez des droits suivants concernant les traitements IA :</p>
              <ul className="list-disc pl-6 space-y-2">
                <li><strong className="text-foreground">Droit d&apos;opposition</strong> : vous pouvez refuser que vos données soient traitées par les fonctionnalités IA, sans que cela n&apos;affecte votre accès aux autres fonctionnalités du Service.</li>
                <li><strong className="text-foreground">Droit à l&apos;information</strong> : vous êtes informé lorsqu&apos;un traitement IA est utilisé. Les résultats générés par l&apos;IA sont clairement identifiés comme tels dans l&apos;interface.</li>
                <li><strong className="text-foreground">Intervention humaine</strong> : les résultats de l&apos;IA (analyses, prédictions, évaluations) sont fournis à titre indicatif et ne se substituent pas à la décision humaine. L&apos;Utilisateur conserve le contrôle final sur toute action.</li>
                <li><strong className="text-foreground">Minimisation des données</strong> : seules les données strictement nécessaires sont transmises au fournisseur IA pour chaque traitement.</li>
              </ul>
              <p>Pour exercer ces droits, contactez-nous à <strong className="text-foreground">contact@mygestia.immo</strong>.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4">9. Candidatures au programme pilote</h2>
            <div className="space-y-3 text-muted-foreground">
              <p><strong className="text-foreground">Données collectées :</strong> le formulaire de candidature au programme pilote recueille votre nom, votre adresse électronique, votre numéro de téléphone (facultatif), le nombre de sociétés et de lots de votre patrimoine, l&apos;outil de gestion que vous utilisez aujourd&apos;hui, votre message (facultatif) et les paramètres de campagne de l&apos;adresse par laquelle vous êtes arrivé sur la page (paramètres UTM : source, campagne et mot-clé de l&apos;annonce).</p>
              <p><strong className="text-foreground">Finalités :</strong> étudier votre candidature et sélectionner les participants au programme pilote, échanger avec vous pendant le programme, puis, le cas échéant, reprendre contact avec vous pour vous présenter nos offres.</p>
              <p><strong className="text-foreground">Bases légales :</strong> mesures précontractuelles prises à votre demande (article 6.1.b du RGPD) pour l&apos;examen de votre candidature et le déroulement du programme ; intérêt légitime (article 6.1.f du RGPD) pour la mesure de nos campagnes et une éventuelle reprise de contact commerciale, à laquelle vous pouvez vous opposer à tout moment.</p>
              <p><strong className="text-foreground">Destinataires :</strong> l&apos;équipe MyGestia uniquement. La candidature nous est transmise par courriel via notre prestataire d&apos;envoi de courriels, Resend. Vos données ne sont ni vendues ni cédées à des tiers.</p>
              <p><strong className="text-foreground">Durée de conservation :</strong> 3 ans à compter de notre dernier contact avec vous, puis suppression.</p>
              <p><strong className="text-foreground">Vos droits :</strong> vous disposez des droits d&apos;accès, de rectification, d&apos;effacement, de portabilité et d&apos;opposition décrits à l&apos;article 4. Exercez-les à <strong className="text-foreground">contact@mygestia.immo</strong>. Réclamations possibles auprès de la CNIL (cnil.fr).</p>
            </div>
          </section>
        </div>
      </main>
      <Footer />
    </SiteVitrine>
  );
}
