import { Shield } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Sécurité et confidentialité | Centre d'aide",
  alternates: { canonical: "/aide/securite" },
};

export default function SecuritePage() {
  return (
    <HelpPageLayout
      slug="securite"
      icon={<Shield className="h-6 w-6" />}
      title="Sécurité et confidentialité"
      description="Protection des données, RGPD, authentification à deux facteurs et portail locataire sécurisé."
    >
      <HelpSection id="controle-acces" title="Contrôler les accès sensibles">
        <p>Si un ancien lien du portail est refusé, demandez un nouveau lien. Les fichiers XML et les pièces SEPA sont réservés aux administrateurs dans la GED. Les automatisations acceptent les méthodes GET et POST vers une adresse HTTPS publique sans redirection.</p>
        <p>Si la double approbation est activée, un autre administrateur de la société doit approuver la modification bancaire du fournisseur avant son application.</p>
        <p>Changer ou réinitialiser votre mot de passe déconnecte vos sessions à leur prochaine vérification. Reconnectez-vous sur chaque appareil.</p>
        <p>Pour nommer un administrateur, confirmez votre mot de passe. Un nouvel administrateur doit attendre 48 heures avant de pouvoir en nommer un autre. Le tableau de bord propriétaire exige un rattachement à la société.</p>
        <p>Seul un administrateur peut gérer les destinataires des rapports et attester la vérification d’identité avant de traiter ou exporter une demande RGPD. Vérifiez la personne par un canal déjà connu et confirmez votre mot de passe.</p>
        <p>La fiche détaillée du locataire et la sélection de ses baux nécessitent le rôle gestionnaire ou supérieur. Les coordonnées bancaires sont refusées dans les textes de facture, même séparées par de la ponctuation.</p>
        <p>Pour annuler une demande Stripe, confirmez votre mot de passe. Pour les factures fournisseurs reçues par courriel, un administrateur doit examiner chaque pièce tant que le domaine de l’expéditeur ne peut pas être authentifié.</p>
      </HelpSection>
      <HelpSection id="chiffrement" title="Chiffrement des données sensibles">
        <p>
          {APP_NAME} applique un chiffrement fort sur toutes les données sensibles :
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Données bancaires (IBAN/BIC)</p>
            <p>Les coordonnées bancaires sont chiffrées en base. Les administrateurs et propriétaires de sociétés doivent utiliser la double authentification.</p>
            <p className="mt-2">Toute saisie, modification ou suppression d’IBAN exige votre mot de passe. Le délai de <strong>48 heures minimum</strong> commence une fois les alertes acceptées par le service de messagerie. Les anciennes coordonnées restent en vigueur. Vous pouvez annuler la demande. Les administrateurs et les titulaires concernés sont avertis par courriel à la demande, à l’annulation ou à l’application.</p>
            <p className="mt-2">Pour payer un fournisseur par SEPA ou Qonto, vérifiez directement son IBAN et saisissez-le avant validation. La lecture automatique ne l’enregistre plus. Une demande en cours suspend la validation. Une confirmation vous est demandée si l’IBAN est absent. Après validation, l’IBAN est verrouillé.</p>
            <p className="mt-2">Classez les RIB dans la catégorie dédiée. Les pièces reconnues comme bancaires sont réservées aux administrateurs et exclues des partages externes et de l’assistant documentaire.</p>
            <p className="mt-2">Utilisez les champs bancaires dédiés. Les notes et désignations de facture ne doivent contenir ni IBAN ni BIC. La note est modifiable uniquement en brouillon. Une mention détectée peut bloquer l’émission. Pour une facture déjà validée, demandez une revue comptable.</p>
            <p className="mt-2">Les courriers acceptent uniquement une mise en forme simple. Vérifiez l’aperçu de vos anciens modèles personnalisés, car les balises non autorisées sont affichées en texte. Les données de contact restent du texte. La surveillance automatisée signale certaines activités inhabituelles à l’équipe de sécurité pour vérification humaine.</p>
            <p className="mt-2">De même, connecter ou déconnecter le compte Stripe qui reçoit les paiements par carte, ou changer le nom de la banque, demande votre mot de passe et prévient les administrateurs par courriel. Tout nouvel administrateur est annoncé aux autres administrateurs, et ne peut modifier ni les coordonnées bancaires ni le compte Stripe pendant ses 48 premières heures (le propriétaire de la société n'est pas concerné).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Mots de passe</p>
            <p>Hachés avec <strong>bcrypt</strong> (12 rounds). Même en cas de fuite de la base de données, les mots de passe ne peuvent pas être retrouvés.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Sessions</p>
            <p>Jetons JWT signés avec durée limitée à 24 heures. Les sessions expirent automatiquement et nécessitent une nouvelle connexion.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="2fa" title="Authentification à deux facteurs (2FA)">
        <p>
          L'authentification à deux facteurs ajoute une couche de sécurité supplémentaire à votre compte. Même si quelqu'un obtient votre mot de passe, il ne pourra pas se connecter sans le code 2FA.
        </p>
        <HelpStep number={1} title="Activez la 2FA">
          <p>Allez dans <strong>Paramètres &gt; Sécurité</strong>. Cliquez sur <strong>Activer la 2FA</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Scannez le QR code">
          <p>Un QR code s'affiche. Scannez-le avec une application d'authentification (Google Authenticator, Authy, Microsoft Authenticator, etc.).</p>
        </HelpStep>
        <HelpStep number={3} title="Confirmez avec un code">
          <p>Pour créer un compte ou réinitialiser votre mot de passe, sélectionnez le lien correspondant sur la page de connexion. Le survol du lien ne charge pas la page.</p>
          <p>Lors de la connexion, la page se recharge après validation du code pour ouvrir votre espace ou reprendre la connexion au service demandé.</p>
          <p>Entrez le code à 6 chiffres affiché par votre application pour confirmer l'activation. Conservez précieusement vos codes de récupération.</p>
        </HelpStep>
        <InfoBox type="warning">
          Si vous perdez l'accès à votre application d'authentification, les codes de récupération sont le seul moyen de vous reconnecter. Notez-les dans un endroit sûr.
        </InfoBox>
        <InfoBox type="info">
          Formule Enterprise : la double authentification est obligatoire pour les administrateurs de chaque société couverte par l'abonnement Enterprise du propriétaire, et pas seulement pour la société qui porte l'abonnement. Ces administrateurs devront l'activer pour continuer à utiliser l'application.
        </InfoBox>
      </HelpSection>

      <HelpSection id="securite-web" title="Sécurité de l'application web">
        <p>
          L'application applique automatiquement de nombreuses protections :
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li><strong>HTTPS obligatoire</strong> : toutes les communications sont chiffrées en transit</li>
          <li><strong>HSTS</strong> : force le navigateur à toujours utiliser HTTPS</li>
          <li><strong>CSP (Content Security Policy)</strong> : empêche l'injection de scripts malveillants</li>
          <li><strong>X-Frame-Options DENY</strong> : interdit l'intégration de l'application dans une iframe (protection contre le détournement de clic)</li>
          <li><strong>Rate limiting</strong> : limite le nombre de requêtes par seconde pour prévenir les attaques par force brute (3 tentatives de connexion par 10 secondes, 10 requêtes API par 10 secondes)</li>
          <li><strong>Nonce CSP</strong> : chaque page génère un jeton unique pour les scripts inline</li>
        </ul>
      </HelpSection>

      <HelpSection id="rgpd" title="Conformité RGPD">
        <p>
          {APP_NAME} est conforme au Règlement Général sur la Protection des Données (RGPD). Un module dédié est accessible depuis <strong>Documents et réglages › RGPD</strong> dans le menu.
        </p>

        <p className="font-semibold text-foreground mt-4 mb-2">Droits des personnes :</p>
        <p>
          Le module RGPD permet de gérer les demandes d'exercice de droits des locataires et utilisateurs :
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Droit d'accès</strong> : le locataire demande à connaître les données le concernant</li>
          <li><strong>Droit de rectification</strong> : correction des données inexactes</li>
          <li><strong>Droit de suppression</strong> : effacement des données (dans les limites légales)</li>
          <li><strong>Droit de portabilité</strong> : export des données dans un format lisible</li>
          <li><strong>Droit d'opposition</strong> : opposition au traitement de certaines données</li>
        </ul>

        <p className="font-semibold text-foreground mt-6 mb-2">Traiter une demande :</p>
        <p>
          Les administrateurs de la société voient les boutons <strong>Approuver</strong> et <strong>Refuser</strong> sur chaque demande en attente. Approuver demande une confirmation ; refuser exige un motif, enregistré avec la demande, à communiquer à la personne. Une demande ne peut être traitée qu'une fois : si un collègue l'a déjà prise en charge, un message vous l'indique.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Suppression</strong> : la fiche locataire, sa fiche contact, ses contacts secondaires et mandataires sont anonymisés et ses documents non comptables supprimés, dont les courriers de révision de loyer qui lui ont été envoyés, y compris sur un bail cédé depuis à un autre locataire (le lien vers le courrier disparaît de la révision et de la preuve d'envoi ; la preuve garde ses empreintes, mais perd le nom du fichier joint). Dans le journal des actions, son nom (personne physique, avec ou sans accents, y compris sous la forme employée dans les noms de fichiers) est remplacé par « Locataire anonymisé », mot entier seulement (une adresse « rue Saint-Martin » reste intacte). Les noms de ses fichiers sont tous remplacés : par « [fichier effacé] » pour un fichier supprimé, par « [pièce conservée] » pour une pièce gardée (pièce jointe d'une facture ou d'une quittance, document conservé). Ces remplacements portent sur toutes les entrées qui le concernent, lui ou l'un de ses éléments : baux, y compris ceux qu'il a cédés (pour la période où il en était titulaire), factures, quittances, paiements, garanties, avenants. Limite : un nom court suivi d'un autre mot (« Anne De » dans « Anne De Vries ») n'est remplacé que pour sa partie connue. Le journal de ces pièces comptables, elles-mêmes conservées, est donc modifié ; les entrées des autres locataires ne le sont pas. Un export certifié du journal fait avant l'effacement ne correspond plus aux entrées modifiées. Factures, quittances et baux sont conservés. Une fiche contact qui sert aussi ailleurs (par exemple un fournisseur) est conservée, détachée du locataire, et signalée dans la demande pour que vous la revoyiez. Impossible tant qu'un bail est en cours. Les écritures comptables ne sont pas modifiées : le fichier des écritures comptables (FEC) d'un exercice clôturé garde le nom du locataire tel qu'au jour de la clôture, au titre de l'obligation de conservation comptable de 10 ans.</li>
          <li><strong>Statut « Anonymisé — fichiers en suppression »</strong> : les données sont effacées de la base mais certains fichiers n'ont pas encore pu être supprimés du stockage. Un nouvel essai est fait automatiquement chaque semaine ; la demande passe alors à « Traité ». Une reprise du traitement ne clôture jamais une demande dont un fichier attend encore sa suppression.</li>
          <li><strong>Statut « Interrompue — à reprendre »</strong> : le traitement s'est arrêté (erreur technique) alors que des données avaient déjà été modifiées. La demande ne peut plus être refusée : le bouton <strong>Reprendre le traitement</strong> termine l'effacement là où il s'était arrêté. Ces demandes sont toujours affichées en tête de liste, quelle que soit leur ancienneté, et comptées sous « Demandes en attente ». Si la reprise ne peut pas aboutir (par exemple, un locataire enregistré avec la même adresse a un bail en cours et ses données doivent être conservées), le message en donne la cause ; le bouton <strong>Clôturer manuellement</strong>, réservé aux demandes interrompues, termine alors la demande sans rien effacer de plus : le motif est obligatoire et il est enregistré, daté, avec la demande et dans le journal d'audit.</li>
          <li><strong>Accès et portabilité</strong> : l'adresse est recherchée sans tenir compte des majuscules. Si aucune donnée n'est trouvée, l'application vous le signale ; vérifiez l'adresse ou confirmez la clôture (elle est notée dans la demande).</li>
        </ul>

        <p className="font-semibold text-foreground mt-6 mb-2">Registre des traitements :</p>
        <p>
          Le registre documente tous les traitements de données personnelles effectués par l'application : finalité, durée de conservation, base légale et catégories de données.
        </p>

        <p className="font-semibold text-foreground mt-6 mb-2">Durées de conservation :</p>
        <div className="rounded-lg border overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left px-4 py-2.5 font-semibold">Type de données</th>
                <th className="text-left px-4 py-2.5 font-semibold">Durée</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              <tr><td className="px-4 py-2">Locataire actif</td><td className="px-4 py-2">Durée du bail</td></tr>
              <tr><td className="px-4 py-2">Locataire archivé</td><td className="px-4 py-2">5 ans après la dernière sortie effective (remise des clés)</td></tr>
              <tr><td className="px-4 py-2">Pièces d'identité</td><td className="px-4 py-2">3 ans après fin de relation</td></tr>
              <tr><td className="px-4 py-2">Données bancaires</td><td className="px-4 py-2">10 ans (obligation légale)</td></tr>
              <tr><td className="px-4 py-2">Journal d'activité</td><td className="px-4 py-2">1 an</td></tr>
              <tr><td className="px-4 py-2">Consentements</td><td className="px-4 py-2">3 ans après révocation</td></tr>
            </tbody>
          </table>
        </div>
      </HelpSection>

      <HelpSection id="portail" title="Portail locataire">
        <p>
          Chaque locataire dispose d'un <strong>portail personnel sécurisé</strong> accessible via un lien individuel. Le locataire n'a pas besoin de créer de compte {APP_NAME}.
        </p>
        <p>
          Depuis son portail, le locataire peut :
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Consulter ses factures et quittances</li>
          <li>Télécharger ses documents (bail, états des lieux, diagnostics)</li>
          <li>Voir le détail de ses charges</li>
          <li>Consulter son attestation d'assurance</li>
          <li>Effectuer des paiements en ligne</li>
        </ul>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Jean Dupont, locataire de l'Apt 2B, reçoit un email avec un lien sécurisé vers son portail. Il clique, saisit son email, reçoit un code de connexion valable 24h. Sur son portail, il voit : ses 3 dernières factures (dont une en retard), sa quittance de mars, son bail PDF, et un bouton &laquo; Signaler un problème &raquo; qui crée un ticket de maintenance. Il ne peut voir aucune donnée des autres locataires.
          </p>
        </div>
        <InfoBox type="info">
          Chaque session du portail est liée à un locataire et à sa société. Après une modification de ce rattachement ou une mise à jour de la session, une nouvelle connexion peut être demandée. Le locataire n'a pas besoin de créer de compte {APP_NAME} et accède uniquement à ses propres données.
        </InfoBox>
      </HelpSection>

      <HelpSection id="audit" title="Journal d'activité et audit">
        <p>
          Toutes les actions effectuées dans l'application sont enregistrées dans un journal d'audit : création, modification, suppression, consultation de données sensibles, envoi d'emails, connexions, etc.
        </p>
        <p>
          Le journal d'activité est accessible depuis <strong>Mon compte &gt; Activité</strong> ou depuis <strong>Documents et réglages › Journal d'audit</strong> (pour les administrateurs). Ses entrées sont conservées pendant 1 an conformément au RGPD.
        </p>
        <p>
          Chaque entrée du journal contient : la date et l'heure, l'utilisateur, l'action effectuée, l'entité concernée et les détails de la modification.
        </p>
      </HelpSection>

      <HelpSection id="hebergement" title="Hébergement et infrastructure">
        <p>
          Les lieux de stockage varient selon le service utilisé.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Supabase héberge la base de données et les fichiers.</li>
          <li>Vercel héberge l’application.</li>
          <li>Upstash Redis utilise Londres, au Royaume-Uni, comme région principale pour le cache et la limitation des requêtes.</li>
          <li>Sentry stocke les événements de suivi des erreurs dans l’Union européenne.</li>
        </ul>
        <InfoBox type="info">
          Le Royaume-Uni est hors de l’Union européenne. Consultez l’accord de traitement des données pour connaître les prestataires et les transferts internationaux.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur la sécurité">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment activer la double authentification ?</p>
            <p>Allez dans Paramètres &gt; Sécurité &gt; Activer la 2FA. Scannez le QR code avec une application comme Google Authenticator ou Authy, puis confirmez avec le code à 6 chiffres.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">J'ai perdu mon téléphone, comment me reconnecter ?</p>
            <p>Utilisez vos codes de récupération fournis lors de l'activation de la 2FA. Si vous les avez également perdus, contactez le support pour une procédure de vérification d'identité.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Mon compte est verrouillé, que faire ?</p>
            <p>Après 5 tentatives de connexion échouées, le compte est automatiquement verrouillé pendant 15 minutes. Attendez ce délai puis réessayez, ou réinitialisez votre mot de passe via le lien &quot;Mot de passe oublié&quot;.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Mes données sont-elles stockées en France ?</p>
            <p>Le stockage ne se limite pas à la France. La région principale d’Upstash Redis est Londres, au Royaume-Uni. La région de stockage sélectionnée pour Sentry est l’Union européenne.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Un locataire peut-il voir les données d'un autre locataire ?</p>
            <p>Non, le portail locataire est totalement isolé. Chaque locataire ne voit que ses propres données : factures, documents, charges et paiements.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment exercer mes droits RGPD ?</p>
            <p>Depuis <strong>Documents et réglages › RGPD</strong>, cliquez sur Enregistrer une demande. Choisissez le type de droit à exercer : accès, rectification, suppression ou portabilité des données. Un administrateur la traite ensuite avec les boutons Approuver ou Refuser.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Combien de temps mes données sont-elles conservées ?</p>
            <p>Locataire actif : durée du bail. Locataire archivé : 5 ans après sa dernière sortie effective, tous baux confondus (la date de fin prévue au bail ne compte pas), sauf impayé, procédure ou activité récente. Données bancaires : 10 ans (obligation légale comptable). Journal d'activité : 1 an. Consentements : 3 ans après révocation.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">L'application est-elle conforme RGPD ?</p>
            <p>MyGestia propose des outils pour gérer les consentements, les demandes d’exercice des droits et les durées de conservation. Consultez l’accord de traitement des données pour vérifier les lieux de stockage et les transferts applicables à votre utilisation.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment fonctionne le timeout d'inactivité ?</p>
            <p>Après 9 minutes sans activité, un avertissement apparaît. Choisissez « Rester connecté » pour continuer. Au bout de 10 minutes d’inactivité, le serveur refuse la session et vous devez vous reconnecter.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qui peut voir le journal d'activité ?</p>
            <p>Les administrateurs (Admin Société et Super Admin) ont accès à tout le journal depuis Documents et réglages › Journal d'audit. Les utilisateurs standards ne voient que leur propre activité.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
