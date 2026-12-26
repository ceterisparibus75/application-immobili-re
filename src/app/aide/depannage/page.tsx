import { Wrench } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Problèmes fréquents et solutions | Centre d'aide",
  alternates: { canonical: "/aide/depannage" },
};

export default function DepannagePage() {
  return (
    <HelpPageLayout
      slug="depannage"
      icon={<Wrench className="h-6 w-6" />}
      title="Problèmes fréquents et solutions"
      description="Solutions aux problèmes les plus courants : connexion, emails, factures, banque, portail locataire et bien d'autres."
    >
      <InfoBox type="info">
        Si votre problème n'est pas listé ici ou si la solution proposée ne fonctionne pas, contactez le support via le bouton &laquo; Contacter le support &raquo; en bas de page — nous répondons en moins de 4 heures ouvrées.
      </InfoBox>

      <HelpSection id="connexion" title="Problèmes de connexion">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Mon compte est verrouillé</p>
            <p className="text-sm mb-3">
              Après 5 tentatives de connexion échouées, le compte est verrouillé automatiquement pendant 15 minutes. C'est une mesure de sécurité.
            </p>
            <p className="text-sm font-medium text-foreground mb-1">Solution :</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Attendez 15 minutes, puis retentez la connexion.</li>
              <li>Si vous avez oublié votre mot de passe, cliquez sur <strong>Mot de passe oublié</strong> sur la page de connexion.</li>
              <li>Vérifiez que votre clavier n'est pas en majuscules (Caps Lock).</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je ne reçois pas l&apos;email de réinitialisation de mot de passe</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez votre dossier <strong>Spam / Courrier indésirable</strong>.</li>
              <li>L&apos;email est envoyé depuis <strong>no-reply@mygestia.fr</strong> — ajoutez cette adresse à vos contacts.</li>
              <li>Patientez 5 minutes (délai de livraison des emails).</li>
              <li>Vérifiez que vous avez saisi la bonne adresse email (celle utilisée lors de la création du compte).</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je suis déconnecté automatiquement</p>
            <p className="text-sm mb-2">
              L&apos;application déconnecte automatiquement les sessions inactives après 10 minutes. Un avertissement apparaît 1 minute avant la déconnexion.
            </p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Si vous travaillez longtemps sur un formulaire, enregistrez régulièrement.</li>
              <li>La session expire également après 24 heures quelle que soit l&apos;activité.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je ne reçois plus de code d’inscription ou de lien de réinitialisation</p>
            <p className="text-sm">Vérifiez vos courriers indésirables. Chaque adresse dispose de trois demandes par heure pour l’inscription, premier envoi compris, et de trois demandes distinctes pour le mot de passe oublié. Utilisez le dernier code reçu. Après cinq essais infructueux, attendez 15 minutes avant de demander un autre code.</p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Mon lien ou mon code ne fonctionne plus</p>
            <p className="text-sm">Ouvrez le dernier lien complet reçu dans votre courriel. Une réinitialisation ne lève pas un verrouillage en cours. Si plusieurs dossiers du portail locataire utilisent la même adresse, saisissez votre code puis choisissez le dossier voulu dans les deux minutes. Si vos droits changent ou si le délai est dépassé, redemandez un code.</p>
            <p className="text-sm mt-2">Si le PDF du bail a changé avant la mise en signature, rechargez la fiche et vérifiez le nouveau document. Lors d’un import volumineux, laissez la page ouverte pendant les pauses automatiques. Si une erreur subsiste, vérifiez les pièces déjà enregistrées avant de relancer les fichiers concernés.</p>
            <p className="text-sm mt-2">Au retour de la banque, reconnectez-vous si nécessaire dans le même navigateur et terminez la double authentification. Si la demande a expiré, relancez la connexion depuis Banque. En cas d’échec du renouvellement de session, vérifiez votre réseau avant de réessayer.</p>
            <p className="text-sm mt-2">Pour partager une data room, définissez un mot de passe et une date d’expiration future, puis activez-la. Si vous avez quitté la fiche sans copier le lien, régénérez-le et transmettez le nouveau lien aux destinataires. L’ancien lien cessera de fonctionner.</p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Mon code de double authentification (2FA) ne fonctionne pas</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que l&apos;heure de votre téléphone est correcte (la 2FA est sensible à l&apos;heure exacte).</li>
              <li>Essayez le code suivant — les codes changent toutes les 30 secondes.</li>
              <li>Si vous avez perdu accès à votre application d&apos;authentification, utilisez un <strong>code de récupération</strong> (format XXXXX-XXXXX) sauvegardé lors de l&apos;activation du 2FA.</li>
              <li>En dernier recours, contactez le support avec votre adresse email et une preuve d&apos;identité pour désactiver le 2FA.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="emails" title="Problèmes d'emails">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Les emails de relance ou de facture ne sont pas reçus par mes locataires</p>
            <HelpStep number={1} title="Vérifiez l'adresse email du locataire">
              <p>Dans la fiche locataire, vérifiez que l&apos;adresse email est correctement saisie et qu&apos;il n&apos;y a pas de faute de frappe.</p>
            </HelpStep>
            <HelpStep number={2} title="Vérifiez la configuration email de votre société">
              <p>Allez dans <strong>Paramètres &gt; Société</strong> et vérifiez que les champs <strong>Email de contact</strong> et les paramètres d&apos;envoi sont bien renseignés.</p>
            </HelpStep>
            <HelpStep number={3} title="Demandez au locataire de vérifier son courrier indésirable">
              <p>Les emails de gestion locative sont parfois filtrés. Demandez au locataire d&apos;ajouter votre adresse expéditrice à ses contacts.</p>
            </HelpStep>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je ne reçois pas les notifications de l&apos;application</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Allez dans <strong>Paramètres &gt; Notifications</strong> et vérifiez que les notifications par email sont activées.</li>
              <li>Vérifiez votre dossier de courrier indésirable.</li>
              <li>Assurez-vous que votre adresse email dans le profil utilisateur est correcte.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="factures" title="Problèmes de facturation">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Les factures ne sont pas générées automatiquement</p>
            <p className="text-sm mb-2">La génération automatique des brouillons s&apos;exécute chaque jour à 7h du matin. Vérifiez les points suivants :</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Le bail est-il bien en statut <strong>Actif</strong> ? Un bail expiré ou résilié ne génère plus de factures.</li>
              <li>La date de début du bail est-elle passée ?</li>
              <li>La période de facturation est-elle configurée (mensuelle, trimestrielle, etc.) ?</li>
              <li>Y a-t-il déjà une facture en brouillon ou envoyée pour cette période ? L&apos;application ne génère pas de doublon.</li>
            </ul>
            <InfoBox type="tip">
              Vous pouvez générer manuellement une facture depuis la page du bail en cliquant sur <strong>Générer une facture</strong>.
            </InfoBox>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Le montant de la facture est incorrect</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez le loyer et les charges configurés dans le bail (<strong>Baux &gt; [nom du bail] &gt; Modifier</strong>).</li>
              <li>Si une révision de loyer a été appliquée, vérifiez l&apos;historique des révisions dans <strong>Baux &gt; Révisions</strong>.</li>
              <li>Si la facture est encore en brouillon, vous pouvez la modifier directement.</li>
              <li>Si la facture est déjà envoyée, créez un avoir pour annuler et réémettre.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Le PDF de la facture ne s&apos;affiche pas ou ne se télécharge pas</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que le logo de votre société est au format PNG ou JPG et fait moins de 2 Mo.</li>
              <li>Assurez-vous que les informations de la société (SIRET, adresse, email) sont complètes dans les paramètres.</li>
              <li>Essayez depuis un autre navigateur ou en désactivant votre bloqueur de publicités.</li>
              <li>Si le problème persiste, contactez le support en mentionnant le numéro de facture.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Le locataire dit ne pas avoir reçu sa facture</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez l&apos;adresse email du locataire, en priorité l&apos;email de facturation s&apos;il est renseigné.</li>
              <li>Ouvrez la facture depuis <strong>Facturation &gt; Factures</strong>.</li>
              <li>Si elle a déjà été envoyée, utilisez <strong>Renvoyer au locataire</strong>. Le premier envoi reste historisé et le renvoi est tracé dans l&apos;audit.</li>
              <li>Demandez aussi au locataire de vérifier ses courriers indésirables.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Un paiement a été enregistré mais la facture reste &laquo; Impayée &raquo;</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que le paiement est bien associé à la facture (fiche facture &gt; onglet Paiements).</li>
              <li>Le montant du paiement correspond-il exactement au montant de la facture ? Un paiement partiel ne solde pas la facture.</li>
              <li>Rechargez la page — le statut peut mettre quelques secondes à se mettre à jour.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="banque" title="Problèmes de banque et rapprochement">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">La synchronisation bancaire ne ramène pas de nouvelles transactions</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>La synchronisation automatique s&apos;exécute chaque jour à 6h. En dehors de ce créneau, lancez une synchronisation manuelle depuis la fiche du compte.</li>
              <li>Vérifiez que la connexion Open Banking est toujours active (statut &laquo; Connecté &raquo; dans <strong>Banque &gt; Connexions</strong>).</li>
              <li>Certaines banques nécessitent une ré-authentification tous les 90 jours (SCA/DSP2). Si la connexion est expirée, reconnectez-la.</li>
              <li>Les transactions apparaissent généralement dans un délai de 1 à 2 jours ouvrés selon la banque.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Le rapprochement automatique ne trouve pas de correspondance</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Le rapprochement automatique se base sur le <strong>montant exact</strong> et une <strong>date proche</strong>. Si le montant diffère (paiement partiel, frais bancaires déduits), il ne match pas.</li>
              <li>Vérifiez que la facture est bien en statut &laquo; Envoyée &raquo; ou &laquo; En retard &raquo; (les brouillons ne sont pas proposés au rapprochement).</li>
              <li>Rapprochez manuellement en sélectionnant la transaction et la facture.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;export FEC est vide ou incomplet</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que des écritures comptables existent pour la période sélectionnée (menu <strong>Comptabilité et rapports › Comptabilité</strong>).</li>
              <li>Seules les écritures <strong>validées</strong> sont incluses dans le FEC (pas les brouillons).</li>
              <li>Vérifiez que le plan comptable est configuré avec des numéros de comptes valides.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="portail" title="Problèmes du portail locataire">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Mon locataire ne peut pas accéder au portail</p>
            <HelpStep number={1} title="Vérifiez que le portail est activé">
              <p>Dans la fiche locataire, vérifiez que l&apos;accès portail est activé. Le locataire doit avoir une adresse email valide dans sa fiche.</p>
            </HelpStep>
            <HelpStep number={2} title="Renvoyez l'invitation">
              <p>Depuis la fiche locataire, cliquez sur <strong>Envoyer l&apos;invitation portail</strong>. Le locataire reçoit un email avec un lien d&apos;accès.</p>
            </HelpStep>
            <HelpStep number={3} title="Vérifiez l'URL du portail">
              <p>L&apos;URL du portail est différente de l&apos;URL principale de l&apos;application. Communiquez la bonne adresse à votre locataire.</p>
            </HelpStep>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Le locataire ne voit pas ses factures sur le portail</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Seules les factures avec le statut <strong>Envoyée</strong>, <strong>En retard</strong> ou <strong>Payée</strong> sont visibles sur le portail. Les brouillons sont masqués.</li>
              <li>Vérifiez que la facture est bien associée au bon bail et au bon locataire.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="ia" title="Problèmes liés à l'intelligence artificielle">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;analyse de document par IA échoue ou reste en &laquo; En cours &raquo;</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>L&apos;analyse peut prendre jusqu&apos;à 2 minutes pour les documents volumineux. Attendez avant de réessayer.</li>
              <li>Les formats acceptés sont : PDF, JPG, PNG. Les fichiers Excel ou Word ne sont pas analysés par l&apos;IA.</li>
              <li>La taille maximale d&apos;un document est de 20 Mo.</li>
              <li>Si l&apos;analyse reste bloquée plus de 5 minutes, le système réessaiera automatiquement la nuit (cron horaire de reprise).</li>
              <li>Vous pouvez forcer une nouvelle analyse en supprimant le document puis en le déposant de nouveau.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;assistant IA ne répond plus ou renvoie une erreur</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Rechargez la page et réessayez.</li>
              <li>L&apos;assistant IA nécessite une connexion internet stable.</li>
              <li>En cas d&apos;interruption du service IA, une bannière s&apos;affiche dans l&apos;application. Consultez la page statut si elle est disponible.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;évaluation patrimoniale renvoie des résultats incohérents</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que la fiche du lot contient des informations complètes : surface, type de bien, adresse précise, état général.</li>
              <li>L&apos;évaluation est basée sur des données de marché (DVF) et peut manquer de précision dans les zones rurales peu actives.</li>
              <li>Le score de confiance indiqué dans le résultat vous donne une indication de la fiabilité de l&apos;estimation.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="indices" title="Problèmes d'indices INSEE">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;indice du dernier trimestre n&apos;est pas disponible</p>
            <p className="text-sm mb-2">
              L&apos;INSEE publie les indices IRL, ILC, ILAT et ICC avec un délai d&apos;environ 45 à 60 jours après la fin du trimestre. L&apos;application synchronise automatiquement les indices le 1er de chaque mois.
            </p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Si l&apos;indice attendu n&apos;est pas encore publié par l&apos;INSEE, il n&apos;est pas disponible dans l&apos;application — c&apos;est normal.</li>
              <li>Consultez directement le site de l&apos;INSEE pour vérifier si l&apos;indice a été publié.</li>
              <li>Vous pouvez saisir manuellement une valeur d&apos;indice dans <strong>Révisions &gt; Indices INSEE</strong> en attendant la synchronisation automatique.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="performance" title="Lenteurs et problèmes d'affichage">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;application est lente ou ne répond pas</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez votre connexion internet.</li>
              <li>Videz le cache de votre navigateur (<strong>Ctrl + Maj + Suppr</strong> sur Windows, <strong>Cmd + Maj + Suppr</strong> sur Mac).</li>
              <li>Essayez un autre navigateur (Chrome, Firefox, Edge).</li>
              <li>Si vous avez un grand nombre de lots ou de factures, certaines pages peuvent prendre quelques secondes à charger — c&apos;est normal.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Une page affiche une erreur blanche ou un message d&apos;erreur</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Rechargez la page avec <strong>F5</strong> ou <strong>Ctrl + R</strong>.</li>
              <li>Si l&apos;erreur persiste, notez l&apos;URL de la page et le message d&apos;erreur, puis contactez le support.</li>
              <li>Essayez de naviguer vers la page depuis le menu principal plutôt que depuis un lien direct ou les favoris.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Les graphiques du tableau de bord ne s&apos;affichent pas</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Les graphiques nécessitent des données existantes (baux, factures) pour s&apos;afficher. Si vous venez de créer votre compte, le tableau de bord sera vide.</li>
              <li>Désactivez les extensions de navigateur (bloqueurs de publicités, etc.) qui peuvent bloquer le rendu des graphiques.</li>
            </ul>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="donnees" title="Problèmes de données et d'imports">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">L&apos;import de données échoue</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que le fichier est au format CSV ou Excel (.xlsx) et qu&apos;il correspond au modèle fourni (téléchargeable depuis la page d&apos;import).</li>
              <li>Les en-têtes de colonnes doivent correspondre exactement au modèle.</li>
              <li>Vérifiez qu&apos;il n&apos;y a pas de lignes vides dans le fichier.</li>
              <li>La taille maximale du fichier d&apos;import est de 20 Mo.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">J&apos;ai supprimé des données par erreur</p>
            <p className="text-sm mb-2">
              Les locataires, baux et documents sont conservés en base de données même après suppression (suppression logique). Contactez le support <strong>rapidement</strong> pour une restauration.
            </p>
            <InfoBox type="warning">
              Les données supprimées peuvent être restaurées dans un délai de 30 jours. Au-delà, la restauration n&apos;est plus garantie.
            </InfoBox>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="abonnement" title="Problèmes d'abonnement et de limites">
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je ne peux plus ajouter de lots ou d&apos;utilisateurs</p>
            <p className="text-sm mb-2">Votre plan actuel a des limites :</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li><strong>STARTER</strong> : 20 lots, 2 utilisateurs, 1 société</li>
              <li><strong>PRO</strong> : 50 lots, 5 utilisateurs, 3 sociétés</li>
              <li><strong>ENTERPRISE</strong> : illimité</li>
            </ul>
            <p className="text-sm mt-2">Pour augmenter ces limites, allez dans <strong>Compte &gt; Abonnement &gt; Changer de plan</strong>.</p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Un abonnement pour toutes mes sociétés : comment ça marche ?</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Le propriétaire du compte a <strong>un seul abonnement</strong>, souscrit depuis l&apos;une de ses sociétés (la société qui porte l&apos;abonnement).</li>
              <li>Cet abonnement couvre <strong>ses propres sociétés</strong>, et elles seules : 1 avec Starter, 3 avec Pro, sans limite avec Enterprise. La société qui porte l&apos;abonnement passe en premier, puis les autres de la plus ancienne à la plus récente.</li>
              <li>Une société appartenant à un autre propriétaire n&apos;est jamais couverte : elle a besoin de son propre abonnement.</li>
              <li>Pour couvrir plus de sociétés, changez de formule depuis la société qui porte l&apos;abonnement. Il est impossible d&apos;ouvrir un second abonnement pour le même propriétaire.</li>
              <li>Vous pouvez souscrire une formule qui ne couvre pas toutes vos sociétés : avant le paiement, l&apos;écran indique celles qui resteront en lecture seule.</li>
              <li>Une société non couverte reste consultable en <strong>lecture seule</strong> : ses données sont conservées.</li>
              <li>Chaque société couverte doit tenir dans les limites de la formule (lots, utilisateurs) : sinon la souscription, le réabonnement ou le changement de formule est refusé, et le message indique la société à réduire.</li>
              <li>Rattacher une société existante : elle passe toujours après vos autres sociétés, qui restent couvertes. Si votre formule est complète, elle est rattachée en lecture seule, après votre accord (l&apos;écran vous le demande avant de valider).</li>
              <li>Le rattachement est refusé si la société porte encore son propre abonnement, sans résiliation programmée, alors que votre compte en a déjà un (un seul abonnement par propriétaire), ou si vous n&apos;avez pas d&apos;abonnement payant et gérez déjà une société.</li>
              <li>Dès que la résiliation de l&apos;abonnement propre de la société est programmée, vous pouvez la rattacher. Jusqu&apos;à la fin de la période payée, les deux abonnements coexistent : leurs quotas de sociétés s&apos;additionnent et la meilleure des deux formules s&apos;applique à toutes vos sociétés couvertes. À la fin de la période, la société n&apos;est couverte par votre abonnement que s&apos;il y reste une place : elle passe après vos autres sociétés, sinon elle reste en lecture seule (données conservées).</li>
              <li>Une société qui compte déjà plus de lots ou d&apos;utilisateurs que n&apos;en autorise votre formule (celle qui restera après la fin de la période, s&apos;il y a lieu) ne peut pas être rattachée : le message indique la formule nécessaire, à prendre d&apos;abord, comme pour une souscription ou un changement de formule (c&apos;est aussi le cas d&apos;une société dont le propre abonnement est déjà dépassé). Si votre formule est complète, une telle société peut en revanche être rattachée en lecture seule : l&apos;avertissement nomme alors les plafonds dépassés et la formule qu&apos;il faudra pour la rendre modifiable. Un abonnement en impayé est contrôlé comme s&apos;il était payé.</li>
              <li>Pendant cette période, chaque geste est aussi vérifié sur la situation d&apos;après : si un rattachement, une création de société, l&apos;ajout d&apos;un lot (y compris le lot créé avec un bail, dans l&apos;assistant de création ou à l&apos;import d&apos;un bail PDF, et les lots d&apos;un import de fichier, comptés sur les seules lignes acceptées) ou d&apos;un utilisateur dépasse la formule qui restera après la fin de la période, l&apos;écran vous prévient (« au-delà de votre formule après le … ») et vous demande votre accord avant de continuer. Pour une série de créations, par exemple un immeuble et ses lots lus par l&apos;IA, la question n&apos;est posée qu&apos;une fois, au lot qui franchit la limite : les lots qui tiennent dans la formule sont créés avant ; la question indique combien de lots la série ajoutera encore et le total qui en résultera ; si vous refusez, ces lots ne sont pas créés et ceux déjà créés sont conservés. Pour un rattachement, votre accord ne vaut que pour l&apos;avertissement affiché : si la situation a changé entre-temps (par exemple une société créée dans un autre onglet), rien n&apos;est rattaché et un message vous invite à cliquer de nouveau sur « Rattacher » pour voir la nouvelle situation. Une société créée pendant la période passe après la société rattachée. Un changement de formule ou une résiliation tient compte de la fin programmée de l&apos;autre abonnement : une baisse de formule qui laisserait, à la fin de la période, des sociétés hors formule ou au-delà des limites est refusée, avec le détail.</li>
              <li>Si la résiliation de l&apos;abonnement de la société rattachée est annulée, deux abonnements seront facturés : aucun accès n&apos;est coupé et l&apos;anomalie est signalée à l&apos;équipe MyGestia, une fois par jour tant qu&apos;elle dure (elle n&apos;apparaît pas dans votre journal d&apos;activité) ; résiliez l&apos;un des deux depuis « Gérer la facturation ».</li>
              <li>Pendant un changement d&apos;abonnement, la création ou le rattachement d&apos;une société, l&apos;ajout d&apos;un lot ou d&apos;un utilisateur est refusé tout de suite avec le message « Un changement d&apos;abonnement est en cours, réessayez dans un instant » : rien n&apos;est créé, réessayez une fois le changement terminé (quelques secondes en général, au plus quelques minutes si Stripe a été modifié et que l&apos;affichage n&apos;est pas encore à jour).</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je ne peux pas créer une nouvelle société</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>S&apos;il reste une place dans votre formule, la nouvelle société est couverte tout de suite.</li>
              <li>Si votre formule est complète, la création est refusée : passez à la formule supérieure depuis <strong>Compte &gt; Abonnement</strong>.</li>
              <li>Sans abonnement payant, vous pouvez créer une seule société, avec son essai gratuit de 14 jours.</li>
              <li>La société de démonstration ne compte pas.</li>
              <li>Une société exemptée de facturation (groupe mandataire) est gratuite et ne compte pas : elle peut être créée même si votre formule est complète. Elle n&apos;ouvre aucun droit de création supplémentaire : vos autres sociétés suivent les mêmes règles que tout le monde.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Je veux passer à une formule inférieure</p>
            <p className="text-sm">
              La rétrogradation est refusée tant que vous dépassez les limites de la formule visée : nombre de sociétés, lots ou utilisateurs d&apos;une société. Le message indique lesquels réduire avant de réessayer. La règle s&apos;applique aussi quand un paiement est en retard. Changez de formule depuis l&apos;application : le portail de paiement Stripe ne le permet pas s&apos;il est configuré ainsi.
            </p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Que se passe-t-il si j&apos;annule mon abonnement ?</p>
            <p className="text-sm">
              Avant de valider, l&apos;écran liste les sociétés qui passeront en lecture seule, en tenant compte des autres résiliations déjà programmées sur votre compte. Vous gardez l&apos;accès complet jusqu&apos;à la fin de la période payée ; ensuite, vos sociétés passent en lecture seule et leurs données sont conservées.
            </p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Ma période d&apos;essai a expiré mais je veux continuer</p>
            <p className="text-sm">
              La période d&apos;essai dure 14 jours. À son expiration, la société passe en lecture seule (données conservées). Allez dans <strong>Compte &gt; Abonnement</strong> pour souscrire à un plan payant et retrouver l&apos;accès complet.
            </p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">Mon paiement Stripe a échoué</p>
            <ul className="text-sm list-disc pl-5 space-y-1">
              <li>Vérifiez que les informations de votre carte sont à jour dans <strong>Compte &gt; Abonnement &gt; Gérer le paiement</strong>.</li>
              <li>Votre banque peut bloquer les paiements en ligne — contactez-la pour autoriser la transaction.</li>
              <li>En cas d&apos;échec persistant, contactez le support avec votre identifiant de société.</li>
            </ul>
            <p className="text-sm mt-2">
              Dès le premier échec de paiement, l&apos;abonnement passe « En retard de paiement » et <strong>toutes les sociétés qu&apos;il couvre passent en lecture seule</strong> (données conservées) tant que le paiement n&apos;est pas régularisé ; un bandeau le rappelle, y compris quand le premier paiement n&apos;a pas abouti. L&apos;accès complet revient dès que Stripe confirme le règlement.
            </p>
          </div>

          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-2">J&apos;ai changé de plan : quel abonnement est retenu ?</p>
            <p className="text-sm">
              MyGestia ne retient que l&apos;abonnement en cours de votre société, ou un abonnement plus récent et actif. Une notification tardive de Stripe sur un ancien abonnement résilié ne remplace jamais votre plan actuel. Si Stripe ne répond pas, la page Abonnement affiche les dernières informations enregistrées (date de fin de période, date de résiliation prévue) et la vérification est retentée plus tard.
            </p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
