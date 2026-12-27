import { FolderLock } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Documents, preuves et signatures | Centre d'aide",
  alternates: { canonical: "/aide/documents" },
};

export default function DocumentsPage() {
  return (
    <HelpPageLayout
      slug="documents"
      icon={<FolderLock className="h-6 w-6" />}
      title="Documents, salle de données, preuves d'envoi et signatures"
      description="Stockez, organisez, partagez, prouvez vos envois et faites signer vos documents en toute sécurité."
    >
      <HelpSection id="stockage" title="Stockage sécurisé des documents">
        <p>Dans Documents, utilisez l’arborescence par immeuble, le fil d’Ariane et les boutons Précédent, Suivant et Dossier parent. Une recherche ou une catégorie inclut les sous-dossiers. « Tous les fichiers » donne accès aux filtres transversaux. Déposez un dossier, vérifiez les fichiers retenus et choisissez le rattachement avant de confirmer. Les sous-dossiers contenant des fichiers importés sont conservés. Les dossiers vides et les fichiers cachés sont ignorés.</p>
        <p>Les preuves d’envoi, les résumés et les étiquettes générées par IA nécessitent au moins le rôle Gestionnaire. Le fichier JSON de preuve exclut le contenu HTML et les destinataires en copie cachée.</p>
        <p>Dans Factures fournisseurs, les pièces des expéditeurs inconnus attendent une décision administrative. Vérifiez l’origine par un autre canal avant d’autoriser une adresse. En cas de doute, refusez la pièce. Une autorisation permanente peut être retirée.</p>
        <p>Pour les téléchargements internes, le rôle Comptable suffit pour les factures et quittances. Les dossiers documentaires, baux, diagnostics et pièces du portail exigent le rôle Gestionnaire. Les pièces bancaires identifiées dans la GED restent réservées aux administrateurs. Les locataires utilisent leur portail dédié.</p>
        <p>
          {APP_NAME} offre un espace de stockage sécurisé pour tous vos documents immobiliers. Les fichiers sont hébergés sur Supabase Storage (infrastructure européenne) et leur ouverture depuis la GED passe par un contrôle de vos droits. Seuls les administrateurs peuvent attribuer ou retirer la catégorie RIB. Cette restriction couvre aussi les versions du document. Choisissez une catégorie dans la liste. Pour une pièce bancaire, utilisez la catégorie RIB même si le nom du fichier est neutre.
        </p>
        <p>
          Les documents peuvent être rattachés à différentes entités : immeuble, lot, bail, locataire ou société. Ils sont automatiquement classés par catégorie.
        </p>
        <p>
          Depuis une fiche locataire, le bloc <strong>Documents</strong> permet d'ouvrir directement les documents filtrés sur ce locataire ou d'ajouter un nouveau document déjà pré-rattaché.
        </p>

        <p className="font-semibold text-foreground mt-6 mb-2">Catégories de documents :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Patrimoine</strong> : titres de propriété, actes d'acquisition, plans, diagnostics, permis et autorisations de travaux</li>
          <li><strong>Location</strong> : baux, avenants, états des lieux et quittances</li>
          <li><strong>Juridique société</strong> : statuts, PV d'assemblée, Kbis, mandats de gestion et règlements de copropriété</li>
          <li><strong>Financier</strong> : comptes annuels, liasses fiscales, budgets, expertises et factures</li>
          <li><strong>Assurance</strong> : attestations locataires, polices immeuble et attestations décennales</li>
          <li><strong>Administratif</strong> : contrats prestataires, courriers, correspondances et autres documents</li>
        </ul>
      </HelpSection>

      <HelpSection id="upload" title="Ajouter un document">
        <HelpStep number={1} title="Choisissez l'entité">
          <p>Depuis la fiche d'un immeuble, d'un bail ou d'un locataire, accédez à la section <strong>Documents</strong>. Sur une fiche locataire, le bouton <strong>Ajouter un document</strong> ouvre le formulaire avec le locataire déjà sélectionné.</p>
        </HelpStep>
        <HelpStep number={2} title="Déposez le fichier">
          <p>Cliquez sur <strong>Ajouter un document</strong>. Sélectionnez le fichier sur votre ordinateur (PDF, JPG, PNG, DOCX acceptés). La taille maximale est de 20 Mo par fichier.</p>
        </HelpStep>
        <HelpStep number={3} title="Renseignez les métadonnées">
          <p>Donnez un nom au document, sélectionnez la catégorie groupée et, si applicable, la date d'expiration. Vous pouvez aussi ajouter des étiquettes (champ <strong>Tags</strong>) pour faciliter la recherche. Les documents avec date d'expiration déclenchent des alertes automatiques.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous recevez le DPE de l'immeuble &laquo; Résidence les Acacias &raquo; au format PDF. Depuis la fiche immeuble &gt; Documents, cliquez sur Ajouter, déposez le fichier &laquo; DPE_Acacias_2026.pdf &raquo;, catégorie &laquo; Diagnostic &raquo;, date d'expiration 15/04/2036. Le document est stocké, un badge vert &laquo; Valide &raquo; s'affiche. Dans 9 ans et 9 mois, un badge orange &laquo; Expire bientôt &raquo; vous alertera.
          </p>
        </div>
        <InfoBox type="tip">
          Les documents sont déposés via des adresses signées (envoi direct vers le stockage sécurisé), ce qui garantit que le fichier ne transite jamais par nos serveurs applicatifs.
        </InfoBox>
      </HelpSection>

      <HelpSection id="preuves-envoi" title="Preuves d'envoi et attestations">
        <p>
          Le registre <strong>Documents &gt; Preuves d'envoi</strong> centralise les preuves des emails importants : factures, quittances, décomptes annuels de charges, courriers et relances.
        </p>
        <p>
          Chaque preuve conserve le destinataire, le sujet, la date d'envoi, l'identifiant Resend, le statut de livraison, l'empreinte du contenu HTML envoyé et, lorsqu'une pièce jointe existe, l'empreinte du PDF envoyé.
        </p>
        <HelpStep number={1} title="Suivre le statut">
          <p>Les cartes de synthèse indiquent les emails envoyés, livrés, retardés, rejetés, en plainte ou échoués. Les filtres permettent d'isoler un statut (ou l'ensemble des échecs de livraison : rejetés ou en échec, comme dans le lien du digest quotidien), un module métier, un destinataire ou une période.</p>
        </HelpStep>
        <HelpStep number={2} title="Comprendre l'ordre des statuts">
          <p>La preuve est créée juste avant l'envoi, au statut <strong>En cours d'envoi</strong> ; elle passe à <strong>Envoyé</strong> dès que Resend accepte le courriel, ou à <strong>Échec</strong> s'il le refuse. Une preuve restée « En cours d'envoi » signale un envoi interrompu ou une issue incertaine (la messagerie n'a pas répondu) ; sans confirmation au bout de 24 heures, elle s'affiche <strong>À vérifier</strong> : le courriel a pu partir ou non, vérifiez auprès du destinataire avant tout renvoi. Si la messagerie confirme plus tard, le statut se met à jour. Si la preuve n'a pas pu être enregistrée avant l'envoi (incident passager), elle l'est juste après ; une notification de Resend reçue entre-temps (un échec immédiat, par exemple) est conservée puis reportée sur la preuve, qui affiche alors son vrai statut. Le statut ne revient jamais en arrière : <strong>Envoyé</strong>, puis <strong>Retardé</strong>, puis <strong>Livré</strong>. <strong>Rejeté</strong>, <strong>Plainte</strong> et <strong>Échec</strong> sont définitifs. Une notification ancienne reçue en retard (par exemple un retard de 8 h 15 reçu après la livraison de 8 h 20) est conservée dans l'historique mais ne change pas le statut. <strong>Échec</strong> couvre un envoi refusé par Resend et une adresse placée sur sa liste de suppression (le courriel n'est pas parti) ; le motif est affiché sur la preuve et l'échec figure dans le récapitulatif quotidien.</p>
        </HelpStep>
        <HelpStep number={3} title="Consulter une preuve">
          <p>La page détail affiche l'historique complet des événements Resend, les horodatages, les empreintes SHA-256, le contexte métier lié et les preuves associées au même document ou au même destinataire.</p>
        </HelpStep>
        <HelpStep number={4} title="Exporter le dossier de preuve">
          <p>Vous pouvez exporter une attestation PDF pour un envoi précis, un export JSON complet avec les données techniques ou un export CSV filtré pour un audit global. L'export CSV contient toutes les preuves de la période choisie, jusqu'à 100 000 lignes ; au-delà, aucun fichier n'est produit et un message vous demande de réduire la période.</p>
        </HelpStep>
        <InfoBox type="info">
          Les notifications reçues de Resend (webhooks) sont conservées avec leur propre empreinte. Cela permet de prouver que le statut affiché provient bien d'un événement reçu et horodaté.
        </InfoBox>
      </HelpSection>

      <HelpSection id="transferts" title="Transferts de fichiers">
        <p>Filtrez les <strong>Dépôts à reprendre ou à confirmer</strong>. Utilisez <strong>Vérifier les dépôts sans renvoi</strong> avant de reprendre un dossier avec ses originaux. La correspondance du chemin, de la taille et du format ne prouve pas que le contenu est identique. Après une réponse GED perdue, vérifiez le classement des copies retrouvées dans le suivi.</p>
        <p>Lorsque le service est activé, ouvrez Transferts ou sélectionnez des documents dans la GED. Depuis une dataroom, choisissez les invitations déjà ouvertes et les pièces téléchargeables autorisées. Les masques, la lecture seule et les filigranes excluent le transfert.</p>
        <p>Ajoutez jusqu’à 50 fichiers compatibles de 2 Go chacun au maximum, dans la limite cumulée affichée. Sélectionnez les destinataires et la durée. Après une interruption, choisissez le même fichier pour reprendre le dépôt. Utilisez Vérifier le dépôt si la confirmation manque.</p>
        <p>Pour recevoir des pièces, choisissez <strong>Demander des fichiers</strong>, indiquez une seule adresse et confirmez l’envoi. Le déposant a 48 heures à partir de la préparation pour déposer ses pièces par lien personnel et code e-mail, dans la limite affichée. Les pièces bancaires sont exclues. Après analyse, téléchargez les pièces ou importez-les dans la GED avant l’échéance. L’import est limité à 50 Mio par fichier. Vérifiez la catégorie proposée.</p>
        <p>Pour envoyer un dossier, utilisez le sélecteur de dossiers. Le destinataire peut enregistrer l’arborescence sur un navigateur compatible ou télécharger les fichiers un par un. La personnalisation affiche la société, sa couleur, son logo et un contact après vérification. Le suivi permet de simuler le coût du stockage actif à partir de votre propre tarif.</p>
        <p>Dans le suivi, recherchez un titre, un fichier, un dossier ou une adresse e-mail. Combinez cette recherche avec un filtre pour retrouver les envois à confirmer, les collectes, les fichiers refusés ou les échéances sous 48 heures. Effacer les filtres rétablit toute la liste.</p>
        <p>Après réception du code, patientez 30 secondes avant de demander un nouvel envoi. Une fois le code vérifié, l’heure limite de la session apparaît dans le fuseau de votre appareil. Une alerte vous prévient deux minutes avant sa fermeture.</p>
        <p>Attendez la validation antivirus puis déclenchez l’envoi. Chaque destinataire reçoit un lien personnel et demande un code par e-mail. Le suivi indique les téléchargements autorisés. Révoquer un accès bloque les nouvelles demandes. Une adresse de téléchargement déjà délivrée reste valide au maximum une minute. Les copies déjà téléchargées restent chez le destinataire.</p>
        <p>Pour préparer une collecte, ajoutez les pièces attendues au message et relisez-le. Actualisez l’aperçu de la société pour voir son nom et son logo. Pour importer plusieurs pièces vérifiées dans la GED, cochez-les, ajustez le classement et confirmez. En cas d’arrêt, vérifiez les copies déjà effectuées avant de reprendre.</p>
        <p>Dans <strong>Consommation par client</strong>, recherchez une adresse et exportez les résultats en CSV. Le stockage est réparti entre les destinataires initiaux. Renseignez un prix par Go pour estimer un mois à volume constant.</p>
        <p>Pour télécharger une arborescence, choisissez « Enregistrer avec les dossiers » si votre navigateur le propose. Après une pause ou une coupure, utilisez « Reprendre l’enregistrement » dans le même onglet avant la fin de la session. Seul le fichier interrompu repart de zéro. « Oublier la reprise » permet de recommencer dans un autre dossier et conserve les fichiers déjà enregistrés.</p>
        <p>Pour déposer un dossier avec ses sous-dossiers, choisissez « Ajouter un dossier et ses sous-dossiers » dans un navigateur compatible. Vous pouvez ajouter des fichiers séparément. Vérifiez la liste avant de cliquer sur « Déposer les fichiers ». Vider la sélection conserve les fichiers déjà déposés.</p>
        <p>Les fichiers bloqués portent un motif à côté de leur nom. « Retirer les fichiers bloqués » les enlève de la sélection sans toucher aux dépôts existants. Si deux versions ont le même chemin, comparez leur taille et leur date de modification puis retirez celle à écarter.</p>
        <p>La progression indique le volume envoyé pour toute la sélection. Si la confirmation tarde après une coupure, cliquez sur « Vérifier le dépôt » avant de renvoyer la pièce. Une fois la réception confirmée, relancez le dépôt des fichiers restants. Les fichiers déjà confirmés restent déposés.</p>
        <p>Lors d’une collecte, le volume disponible tient compte des fichiers déposés et des places réservées. Retirez les doublons avant de lancer le dépôt. Pour reprendre un fichier interrompu, sélectionnez à nouveau le fichier d’origine.</p>
      </HelpSection>
      <HelpSection id="dataroom" title="Dataroom partagée">
        <p>Dépliez l’indice d’activité pour voir son calcul. Sélectionnez jusqu’à vingt invités pour personnaliser et planifier leurs relances. Une consultation reporte la relance. Avec les droits financiers, comparez les prix, conditions et délais des offres. Vérifiez la présentation PDF avant de la transmettre.</p>
        <p>Ouvrir le contrôle de complétude lance la vérification des pièces. Examinez les écarts avec les baux et états locatifs compatibles, puis téléchargez le rapport interne. Vérifiez les noms et catégories proposés avant de confirmer le classement GED.</p>
        <p>Si la société et la dataroom autorisent l’IA, « Interroger les PDF » permet de rechercher dans les PDF admissibles ou de sélectionner jusqu’à quatre documents. Vérifiez les pages citées. Effacez la conversation sur un appareil partagé.</p>
        <p>Dans le suivi commercial, recherchez un groupe ou une adresse puis filtrez par activité. Le contrôle de complétude permet de copier uniquement les pièces manquantes ou à renouveler. Relisez cette liste avant de la transmettre.</p>
        <p>Le centre de signatures permet de combiner le mois, le circuit et l’état. Le circuit et l’état filtrent le journal. Les compteurs restent ceux du mois et des dossiers accessibles.</p>
        <p>Les administrateurs de société disposant du droit d’écriture dans Documents peuvent ouvrir <strong>Supervision</strong> depuis la liste des datarooms. Consultez le dernier signal du scanner, la purge des fichiers expirés et les contrôles du coffre. Une pièce en attente ou refusée reste bloquée.</p>
        <p>Dans <strong>Clôture</strong>, choisissez une archive ZIP déjà exportée pour comparer son empreinte au journal. Le fichier reste sur votre appareil. Le coffre vérifie séparément les originaux, les accords signés et leurs certificats.</p>
        <p>Les sessions liées à un accord de confidentialité durent 30 minutes. Dans <strong>Mes dossiers acquéreur</strong>, un invité peut retrouver les invitations actives envoyées à son adresse dans cette société et conserver sur cet appareil jusqu’à douze favoris pour la même société et la même adresse vérifiée. Chaque dossier conserve ses propres contrôles. Sur un appareil partagé, utilisez <strong>Effacer ma liste</strong>.</p>
        <p>Pendant l’envoi ou le renvoi du code, les champs sont temporairement désactivés. Après 30 secondes sans confirmation, vous pouvez réessayer. Aucun code supplémentaire n’est demandé automatiquement. Si vous modifiez votre adresse, relisez et acceptez à nouveau l’accord éventuel.</p>

        <p>Starter inclut la dataroom avec invitations ; Pro ajoute la signature de confidentialité par code et la lecture protégée ; Enterprise ajoute les indicateurs financiers et la comparaison des offres. Dans la liste des datarooms, choisissez <strong>Essayer la démo</strong> pour simuler un accès sans publier de document ni envoyer de courriel.</p>
        <p>Dans <strong>Signatures</strong>, créez un modèle et prévisualisez les champs. L’option DocuSign nécessite une configuration dédiée. Choisissez les groupes et les éventuels contresignataires. Le partage devient nominatif. Le destinataire confirme son adresse, signe dans DocuSign puis vérifie la signature dans le portail. Les justificatifs restent dans le coffre de la société.</p>
        <p>Dans <strong>Publication et droits</strong>, sélectionnez la version, les zones à masquer et l’étape de diffusion. Les masques sont appliqués sur les pages affichées. Vérifiez chaque page avant publication. Contrôlez les permissions en simulant les droits de l’invité.</p>
        <p>Dans <strong>Comparer les participants</strong>, l’indice d’activité tient compte des demandes de pièces, des dépôts et de l’activité récente. Il ne mesure pas la solvabilité. Activez une relance après ouverture uniquement pour les invitations choisies. Dans <strong>Investissement</strong>, comparez les dernières propositions de la version publiée et téléchargez sa présentation PDF.</p>
        <p>Dans <strong>Complétude et rapport de due diligence</strong>, lancez le contrôle puis vérifiez les écarts et les justificatifs. Les rapports texte et PDF sont réservés à votre équipe. Sur un brouillon, relisez les changements de nom et de classement avant de confirmer jusqu’à 30 pièces à la fois.</p>
        <p>Dans <strong>Indexations locatives</strong>, vérifiez les baux en cours liés au dossier. Les écarts annuels HT rapprochent le loyer en vigueur et le loyer théorique. Le calcul exclut les dossiers incomplets, les révisions en attente et les révisions validées qui n’ont pas encore pris effet. Vérifiez la clause et ses avenants avant toute décision. Ce contrôle ne modifie aucun loyer.</p>
        <p>Dans <strong>Pilotage</strong>, repérez sur un rapport complet les adresses ayant consulté au moins la moitié des pièces sans offre connue. Dans <strong>Investissement</strong>, comparez les dépôts successifs de la même version et simulez les dates de signature en jours calendaires.</p>
        <p>Dans <strong>Confidentialité</strong>, recherchez une preuve DocuSign par titre, signataire, adresse ou numéro. Vérifiez les enveloppes en attente depuis sept jours et les anomalies d’intégrité. Le filtre ne relance aucun signataire.</p>
        <p>Dans l’assistant invité, <strong>Présélectionner sans IA</strong> permet de vérifier les PDF retenus avant de consommer du quota. Cliquez sur une citation pour consulter la page si son aperçu est autorisé. Vérifiez les montants dans le texte original.</p>
        <p>Dans le simulateur de valorisation, <strong>Tester un prix d’acquisition</strong> déduit la vacance et les charges, calcule le rendement net et indique la part des hausses nécessaire à votre objectif. Limitez le prix et les charges aux baux chiffrés.</p>
        <p>Pour <strong>Simuler la valeur des loyers indexés</strong>, choisissez le taux de capitalisation brut et la part des hausses potentiellement récupérables à retenir. Les baisses restent intégrales. Comparez les trois hypothèses de taux et ouvrez les contributions par bail. Ce calcul porte uniquement sur les baux chiffrés et reste dans votre navigateur.</p>
        <p>Dans <strong>Investissement</strong>, indiquez le prix cible et vos critères de financement et de délai. Triez les offres, vérifiez les informations manquantes et cochez celles à comparer. Le CSV confidentiel de la sélection exclut les coordonnées et le texte libre. Les coches ne modifient aucun statut.</p>
        <p>Côté invité, cochez <strong>Agent Indexations</strong> pour repérer les pages qui mentionnent une clause, un indice ou une révision. Choisissez une question puis cliquez sur <strong>Analyser</strong>. L’agent utilise uniquement les PDF admissibles de votre invitation. Il ne consulte pas le rapport interne. Pour une comparaison précise, choisissez jusqu’à quatre pièces.</p>
        <p>L’assistant invité vérifie ses citations dans le texte des pages PDF autorisées. Les images numérisées sans texte ne sont pas analysées. Relisez le passage cité dans son contexte avant de prendre une décision.</p>
        <p>Dans <strong>Pilotage</strong>, suivez les ouvertures, attribuez des actions à l’équipe et activez si besoin le suivi facultatif du temps avec l’accord du visiteur. Les notes personnelles et favoris de chaque invitation restent privés.</p>
        <p>Avec Enterprise, réglez le message anglais, la couverture et l’assistant visiteur dans Pilotage. Dans <strong>Investissement</strong>, vérifiez les indicateurs avant publication auprès des invitations sélectionnées. Seul le brouillon peut être recalculé automatiquement à l’ouverture. Chaque simulation reste dans le navigateur de l’invité. Toute offre indicative transmise est visible par le gestionnaire habilité.</p>
        <p>Dans <strong>Clôture</strong>, préparez les archives des invités avant révocation ou archivage. Les exports externes excluent les pièces non téléchargeables, masquées ou filigranées. Ne transmettez jamais le ZIP propriétaire à un invité.</p>

        <p>Avec l’abonnement Pro ou Enterprise, activez <strong>Signature électronique de confidentialité</strong> dans Modifier. Le visiteur lit l’accord, indique son prénom et son nom, donne son consentement, puis signe avec un code reçu par courriel, valable dix minutes. Ce contrôle s’applique aussi au lien général. La signature simple vérifie la boîte mail et enregistre le nom déclaré. Retrouvez les justificatifs texte dans <strong>Rapports</strong>. Archivez les dossiers signés.</p>

        <p>Dans <strong>Documents</strong>, choisissez vos immeubles et lots pour préparer les pièces ou générer un état locatif sans nom de locataire. Depuis cette fiche, les nouvelles pièces restent masquées. Contrôlez leur contenu et leurs groupes avant de cliquer sur <strong>Publier</strong>.</p>
        <p>Dans <strong>Vue d’ensemble</strong>, l’assistant vérifie les pièces attendues à partir de leur inventaire et de leurs résumés, y compris les pièces masquées. <strong>Aperçu et IA</strong> permet d’interroger un PDF ou une image, de transcrire un scan ou de repérer des informations à masquer. Les réponses sont à vérifier. L’original reste inchangé. Chaque analyse consomme une unité IA.</p>
        <p>Dans <strong>Accès</strong>, suspendez le lien général si seules les personnes invitées doivent entrer. Choisissez un groupe, une échéance et les rappels éventuels. L’invité confirme son adresse par code. La révocation ne suspend pas le lien général. Le filigrane exige un PDF de 15 Mo maximum.</p>
        <p>Dans <strong>Questions</strong>, activez les échanges privés et demandez une pièce à un contributeur. Ses dépôts restent masqués. Dans <strong>Rapports</strong>, consultez les demandes de fichiers et exportez l’index. Gardez le ZIP des originaux en interne.</p>
        <p>Si le téléchargement est interdit, le visiteur voit une fiche. Avec l’abonnement Pro ou Enterprise, vous pouvez aussi autoriser la lecture protégée page par page. Pour masquer aussi la fiche, choisissez « Masquée ». Les liens directs déjà délivrés restent utilisables jusqu’à leur expiration.</p>
        <p>Le filtre des échéances proches couvre les sept prochains jours. Dans une dataroom, « À traiter » renvoie vers les actions en attente. Recherchez une pièce par nom ou numéro. L’index interne suit les sections. Chaque invité dispose d’un index par section limité aux pièces autorisées. Les numéros peuvent différer entre les deux vues.</p>
        <p>
          La salle de données (module <strong>Dataroom</strong>) est un espace de partage sécurisé destiné à vos partenaires externes : banques, notaires, acquéreurs potentiels, experts-comptables.
        </p>
        <p>Avant activation, définissez une échéance future et un mot de passe de 12 caractères minimum. Transmettez le mot de passe séparément du lien. Seules les datarooms actives et non expirées sont proposées depuis la liste des documents. Si le partage a expiré, modifiez sa date avant activation. Un ajout groupé ne signale au destinataire que les nouvelles pièces. Ajouter à nouveau la même pièce ne déclenche aucun email.</p>
        <HelpStep number={1} title="Créez un lien de partage">
          <p>Depuis les documents d'un immeuble ou d'une société, sélectionnez les documents à partager et cliquez sur <strong>Créer un lien Dataroom</strong>.</p>
        </HelpStep>
        <HelpStep number={2} title="Configurez l'accès">
          <p>Définissez la durée de validité du lien (7 jours, 30 jours, etc.) et un mot de passe. Le destinataire pourra consulter et télécharger les documents sans se connecter à {APP_NAME}. En mode d&apos;accès <strong>E-mail requis</strong>, le visiteur reçoit un code à 6 chiffres à son adresse et doit le saisir avant de voir les documents : le journal d&apos;accès n&apos;enregistre que des adresses vérifiées. En mode <strong>Lien</strong>, l&apos;adresse indiquée par le visiteur est facultative et n&apos;est pas vérifiée.</p>
        </HelpStep>
        <HelpStep number={3} title="Partagez le lien">
          <p>Copiez le lien et envoyez-le à votre interlocuteur par email ou messagerie. Pour votre sécurité, {APP_NAME} ne conserve pas le lien lui-même : il n'est affiché qu'une fois, à la création de la dataroom ou lorsque vous cliquez sur <strong>Générer un nouveau lien</strong>. Pour une dataroom créée en brouillon, activez-la puis générez le lien depuis sa fiche. Générer un nouveau lien rend l'ancien inutilisable : transmettez-le alors à chaque destinataire. Les courriels qui annoncent un nouveau document ne contiennent pas le lien ; le destinataire utilise celui que vous lui avez transmis.</p>
        </HelpStep>
        <p>
          Sur la fiche d'une dataroom, <strong>Ajouter un document</strong> ouvre une recherche par nom dans la GED (20 documents à la fois, du plus récent au plus ancien, bouton <strong>Afficher plus</strong> jusqu'au dernier document, quel que soit le nombre de documents de la GED ; le bouton disparaît une fois la liste complète). Un document placé dans la corbeille de la GED disparaît de la dataroom, côté gestion comme côté destinataire.
        </p>
        <p>
          Les indicateurs (visiteurs identifiés, accès des 7 derniers jours) portent sur toute la vie de la dataroom ; l'historique affiche les 50 derniers accès. Les cases de la checklist de préparation s'enregistrent une par une : deux personnes peuvent cocher en même temps sans effacer le travail de l'autre.
        </p>
        <p>
          <strong>Rapports programmés</strong> : cochez « Activer l'envoi automatique », choisissez la fréquence (quotidienne, hebdomadaire ou mensuelle) et les destinataires (10 au plus). Chaque matin, les destinataires dont le rapport est dû reçoivent par email les statistiques de consultation de la période, une seule fois par jour, par semaine ou par mois : les dernières 24 heures, les 7 derniers jours, ou, pour le rapport mensuel, tout le mois civil précédent, du 1er au dernier jour. Le rapport mensuel part le 1er de chaque mois ; activé en cours de mois (le 16 par exemple), il part dès le prochain envoi du matin et couvre le mois précédent, puis le 1er du mois suivant. Le bloc indique la date et le mois couverts par le prochain rapport. Le bloc indique la date du dernier envoi ; si l'envoi échoue, il est retenté le lendemain, sans renvoyer le rapport aux destinataires qui l'ont déjà reçu dans la période. Une adresse rejetée par la messagerie de son destinataire n'est pas relancée pour la période. Chaque envoi figure dans les preuves d'envoi (type « Rapport de dataroom »).
        </p>
        <InfoBox type="warning">
          Le destinataire de la salle de données n'a accès qu'aux documents que vous avez explicitement sélectionnés. Il ne peut pas naviguer dans l'application ni voir d'autres données.
        </InfoBox>
      </HelpSection>

      <HelpSection id="signatures" title="Signatures électroniques">
        <p>Dans <strong>Documents et réglages → Signatures</strong>, choisissez un mois et filtrez les demandes par état. Les signatures de baux requièrent aussi le droit de lecture des baux. Les accords par code e-mail ne consomment pas d’enveloppe DocuSign.</p>
        <p>Les administrateurs autorisés peuvent renseigner un seuil mensuel, un prix par enveloppe et un budget. Ces alertes ne bloquent pas les envois. Rapprochez le montant estimé de votre facture. Vérifier un compte DocuSign ne change pas le compte émetteur.</p>
        <p>
          {APP_NAME} intègre un module de signature électronique pour faire signer vos documents directement dans l'application : baux, avenants, mandats SEPA, états des lieux, etc.
        </p>
        <HelpStep number={1} title="Préparez le document">
          <p>Déposez le document à signer (PDF). Indiquez les zones de signature pour chaque signataire.</p>
        </HelpStep>
        <HelpStep number={2} title="Envoyez pour signature">
          <p>Renseignez l'email des signataires. Chaque personne reçoit un lien sécurisé pour signer le document depuis son navigateur, sans créer de compte.</p>
        </HelpStep>
        <HelpStep number={3} title="Suivez l'avancement">
          <p>L'état de chaque signature est visible en temps réel : en attente, signé, refusé. Une fois tous les signataires ayant signé, le document final est archivé automatiquement, au nom du locataire titulaire du bail au moment de l'envoi, jamais au nom d'un successeur. Exception : si le bail a été transféré à un autre locataire entre l'envoi et la signature, le document est rattaché au bail et marqué « à classer » (une date de début de bail postérieure à l'envoi n'est pas un transfert). Une demande envoyée avant la mise en place de cette règle est toujours archivée « à classer », avec la mention « envoyé avant le figement du titulaire, à rattacher manuellement au locataire ». Dans les deux cas, les gestionnaires reçoivent une notification « Document signé à classer » : ouvrez le bail et rattachez le document au bon locataire.</p>
          <p>Si l'état d'une demande ne bouge plus, le bouton <strong>Vérifier auprès de DocuSign</strong> du bail relit son état chez DocuSign et archive le document signé si la signature est terminée. {APP_NAME} fait aussi cette vérification chaque jour. Si DocuSign refuse de lire une demande précise, la vérification suivante est espacée (le lendemain, puis environ deux, quatre, sept et quatorze jours plus tard) sans retarder les autres demandes ; au sixième refus, vers le 29ᵉ jour, la vérification automatique s'arrête : les gestionnaires reçoivent une notification « Vérification DocuSign interrompue » (une par demande, à traiter) et le bail l'indique. Utilisez alors le bouton, qui relance le suivi ; un nouvel arrêt plus tard donne une nouvelle notification. Une panne générale de DocuSign (service indisponible, connexion refusée, coupure réseau) ne compte pas : la vérification est simplement refaite le lendemain, même après plusieurs semaines de panne. Si DocuSign confirme, par deux lectures, qu'une enveloppe n'existe pas, la demande passe en « Échec de l'envoi », les gestionnaires reçoivent une notification « Enveloppe DocuSign introuvable » et le document peut être renvoyé. Ce bouton, comme l'envoi à la signature et la récupération du document signé, est réservé aux gestionnaires et administrateurs.</p>
        </HelpStep>
        <InfoBox type="info">
          Après un dépôt confirmé sur la fiche du bail, « Voir » et la signature utilisent immédiatement le nouveau PDF. Un rafraîchissement retardé ne remplace pas le PDF confirmé. Si l’actualisation échoue, rechargez la fiche et vérifiez le document avant de signer. Si le PDF a été remplacé pendant que la page était ouverte, l'envoi est refusé : rechargez la page et vérifiez la nouvelle version. Si DocuSign ne répond pas pendant un envoi, la demande reste « Envoi en cours » et un nouvel envoi est bloqué tant qu'elle n'est pas vérifiée : cela évite d'envoyer deux fois le même bail. Il en va de même d'une demande marquée « Échec de l'envoi » à laquelle une enveloppe DocuSign est pourtant rattachée : {APP_NAME} lit cette enveloppe chez DocuSign (au renvoi, chaque jour et par le bouton) et donne à la demande son vrai statut (envoyée, ouverte, signée, refusée ou annulée) ; tant que DocuSign ne répond pas, le bail affiche « Envoi incertain » et le renvoi reste bloqué, sans déblocage automatique pour éviter un double envoi. Si DocuSign reste injoignable environ trois jours pour un envoi ainsi bloqué (« Envoi en cours » ou « Envoi incertain »), les gestionnaires reçoivent une notification « Envoi en signature bloqué », une seule par panne (une nouvelle panne en donne une nouvelle) : vérifiez l'enveloppe directement dans DocuSign ou contactez le support. Si le message indique que DocuSign refuse l'accès de l'application, DocuSign répond mais n'accepte pas la connexion de {APP_NAME} ; s'il indique « Configuration DocuSign absente ou illisible », DocuSign n'a pas pu être contacté car le réglage de la signature électronique dans {APP_NAME} est incomplet. Dans les deux cas, contactez le support ; le document reste bloqué de la même façon. Si DocuSign refuse seulement la lecture d'une enveloppe, cette demande est revérifiée à intervalles de plus en plus espacés, puis les gestionnaires sont prévenus que le suivi automatique s'arrête ; le bouton « Vérifier auprès de DocuSign » reste disponible, et les autres demandes ne sont pas concernées. Si DocuSign refuse la recherche d'un envoi dont la réponse n'a pas été reçue, la demande reste « Envoi en cours » et bloque un nouvel envoi, sans notification : seul le bouton « Vérifier auprès de DocuSign » de la fiche l'indique ; vérifiez dans DocuSign ou contactez le support. Le support n'est prévenu automatiquement qu'une fois, et pas du tout si une notification « Envoi en signature bloqué » est déjà partie pour cette demande. Un document ou un bail placé dans la corbeille ne peut pas être envoyé à la signature, et un document ou un bail dont un envoi attend encore la confirmation de DocuSign ne peut pas être placé dans la corbeille.
        </InfoBox>
      </HelpSection>

      <HelpSection id="organisation" title="Organisation et recherche">
        <p>
          Les documents sont automatiquement organisés par entité (immeuble, bail, locataire) et par catégorie. Vous pouvez les retrouver de plusieurs façons :
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Par entité</strong> : depuis la fiche d'un immeuble, bail ou locataire, section Documents</li>
          <li><strong>Par locataire</strong> : depuis la fiche locataire, cliquez sur <strong>Voir les documents</strong> pour ouvrir la GED filtrée sur ce locataire</li>
          <li><strong>Par catégorie</strong> : filtrez par thème puis par type de document (diagnostic, bail, facture, assurance, etc.)</li>
          <li><strong>Par recherche</strong> : utilisez la barre de recherche globale ou la recherche de la GED pour retrouver un document par son nom, sa description, ses étiquettes, son résumé IA (celui de la dernière version analysée) ou son contenu. La recherche dans le contenu part dès que vous cessez de taper (2 caractères au moins) ; un indicateur tourne dans le champ pendant qu'elle s'exécute, et un message vous prévient si elle échoue (les résultats par nom, description, étiquettes et résumé restent alors affichés). Au-delà de 500 documents correspondants, la recherche dans le contenu s'arrête et vous invite à affiner la saisie. Un document dont l'IA n'a produit qu'un résumé, sans étiquette, affiche ce résumé normalement</li>
          <li><strong>Par expiration</strong> : les documents arrivant à expiration sont signalés par un badge orange ou rouge</li>
          <li><strong>Par version</strong> : remplacez un fichier tout en conservant l'historique des versions précédentes. L'aperçu et le bouton <strong>Télécharger</strong> de la fiche ouvrent toujours la dernière version (marquée « Actuel ») ; les versions précédentes restent téléchargeables dans l'onglet <strong>Versions</strong>. L'onglet <strong>IA</strong> présente la lecture de cette même version (« Version analysée ») ; chaque nouvelle version d'un PDF ou d'une image est lue automatiquement par l'IA dès son dépôt (dans la limite de votre quota d'analyses). Pendant la lecture, la fiche affiche « Lecture automatique de la version N en cours… » et la lecture de la version précédente, signalée comme telle. La recherche et l'assistant suivent la dernière version : la recherche s'appuie sur le résumé de la dernière version analysée, l'assistant lit le fichier de la version affichée (l'onglet <strong>Chat</strong> l'indique), et l'onglet <strong>Infos</strong> donne la taille et la date de dépôt de cette version. Si la lecture automatique échoue ou si le quota est atteint, la fiche l'indique et le bouton <strong>Analyser la version</strong> reste disponible. Seule la dernière version est lue automatiquement : si vous déposez une nouvelle version avant que la lecture de la précédente ne démarre, ou si la lecture de la précédente avait échoué, elle n'est plus relancée d'office et ne consomme pas votre quota (vous pouvez toujours la demander avec <strong>Analyser la version</strong>). Le texte de chaque nouvelle version PDF est aussi extrait : la recherche dans le contenu porte uniquement sur le texte de la dernière version. Si la dernière version n'a pas de texte lisible (image, PDF scanné, PDF protégé par mot de passe ou endommagé, PDF de plus de 50 Mo, version encore en cours de traitement ou pas encore lue la nuit), le document n'est pas trouvé par son contenu, même si une version précédente en avait un : recherchez alors les documents scannés par leur nom, leur description ou leurs étiquettes. Les PDF dont le texte n'a pas été lu au dépôt (documents anciens, imports, documents déposés depuis un immeuble ou le portail…) sont lus la nuit, quelle que soit leur date de dépôt : ils deviennent trouvables par leur contenu au fil des nuits. Pour un document très long, seules les 60 premières pages sont lues ; un PDF dont la lecture demande trop de temps ou de mémoire n'est pas lu et reste introuvable par son contenu</li>
          <li><strong>Par sélection multiple</strong> : appliquez des actions de masse aux documents cochés. Après une suppression groupée, un bilan indique combien de documents ont été supprimés et combien ont été refusés, avec la raison ; les documents refusés restent cochés</li>
        </ul>
      </HelpSection>

      <HelpSection id="securite" title="Sécurité des documents">
        <p>
          La sécurité de vos documents est assurée par plusieurs mécanismes :
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li><strong>Stockage chiffré</strong> : les fichiers sont stockés sur une infrastructure européenne sécurisée (Supabase Frankfurt)</li>
          <li>Un lien interne de la GED exige une session valide et les droits nécessaires à chaque ouverture.</li>
          <li><strong>Contrôle d'accès</strong> : seuls les utilisateurs ayant accès à la société peuvent voir les documents</li>
          <li><strong>Traçabilité</strong> : chaque consultation, téléchargement et preuve d'envoi est enregistré dans le journal d'activité</li>
          <li><strong>Empreintes cryptographiques</strong> : les preuves d'envoi conservent les empreintes SHA-256 des contenus envoyés et des notifications reçues (webhooks)</li>
          <li><strong>Salle de données isolée</strong> : les partenaires externes ne voient que les documents explicitement partagés</li>
        </ul>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur les documents">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quels formats de fichiers sont acceptés ?</p>
            <p>PDF, JPG, PNG, DOCX et XLSX. La taille maximale est de 20 Mo par fichier.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment partager des documents avec un notaire ou une banque ?</p>
            <p>Depuis le module Dataroom, créez un lien de partage avec les documents sélectionnés. Le lien peut avoir un mot de passe et une durée de validité limitée. Le destinataire consulte les fichiers sans se connecter à {APP_NAME}.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment fonctionne la signature électronique ?</p>
            <p>Déposez un PDF, définissez les zones de signature pour chaque signataire, puis envoyez-le par email. Les signataires signent directement depuis leur navigateur sans créer de compte.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">La signature électronique a-t-elle une valeur légale ?</p>
            <p>Oui, la signature électronique est reconnue par la loi française et européenne (règlement eIDAS). Elle a la même valeur qu'une signature manuscrite.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment retrouver un document précis ?</p>
            <p>Utilisez la recherche globale (Ctrl+K), filtrez par catégorie, par tag ou par entité (immeuble, bail, locataire). Les documents arrivant à expiration sont également signalés par un badge.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment prouver qu'un email important a été envoyé ?</p>
            <p>Ouvrez <strong>Documents &gt; Preuves d'envoi</strong>, filtrez par destinataire, module ou période, puis ouvrez la preuve. Vous pouvez télécharger une attestation PDF ou un export JSON détaillé.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les documents sont-ils sauvegardés automatiquement ?</p>
            <p>Oui, ils sont stockés sur une infrastructure européenne sécurisée (Supabase Frankfurt) avec redondance. Aucune sauvegarde manuelle n'est nécessaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment révoquer l'accès à une salle de données ?</p>
            <p>Depuis la fiche de la dataroom, archivez-la ou cliquez sur <strong>Générer un nouveau lien</strong> : l'ancien lien cesse aussitôt de fonctionner.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je classer automatiquement mes documents ?</p>
            <p>Oui, l'analyse IA (plan Enterprise) catégorise automatiquement les documents déposés en 9 catégories : bail, avenant, quittance, facture, diagnostic, assurance, titre de propriété, contrat et état des lieux.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Que faire si la lecture IA d'un document a échoué ?</p>
            <p>Une lecture en échec est relancée automatiquement toutes les heures, 3 essais au plus. Un essai interrompu avant d'atteindre l'analyse (coupure réseau, service momentanément indisponible) compte aussi, pour que les autres documents en attente passent à leur tour ; un quota d'analyses atteint, en revanche, ne consomme pas d'essai. Au-delà, l'onglet <strong>IA</strong> de la fiche du document affiche « Lecture impossible après 3 essais — relancez après avoir vérifié le fichier ». Vérifiez que le fichier s'ouvre et n'est pas protégé par un mot de passe (ou déposez-en une nouvelle version), puis cliquez sur <strong>Relancer la lecture</strong> : la lecture repart aussitôt et le compteur d'essais revient à zéro.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Que se passe-t-il si j'ouvre un autre document pendant une modification ?</p>
            <p>Si l'onglet <strong>Éditer</strong> contient des modifications non enregistrées, {APP_NAME} vous demande d'abord si vous voulez les abandonner. Si vous refusez, la fiche en cours reste ouverte avec votre saisie ; si vous acceptez, l'autre document s'ouvre avec ses propres informations. Une modification n'est jamais enregistrée sur un autre document que celui que vous éditiez. Passer à un autre onglet de la même fiche (Aperçu, IA, Infos…) conserve votre saisie : vous la retrouvez en revenant sur <strong>Éditer</strong>. Si le document est modifié entre-temps (par exemple par une recatégorisation groupée), la fiche vous en avertit et seuls les champs que vous avez changés sont enregistrés ; sans saisie de votre part, le formulaire reprend simplement les valeurs à jour. Vous pouvez enregistrer plusieurs fois de suite : chaque enregistrement n'envoie que ce que vous venez de changer, sans revenir sur le précédent. Si un champ que vous modifiez a été changé par quelqu'un d'autre depuis l'ouverture de la fiche, rien n'est enregistré et un message vous demande de recharger la page avant de refaire votre modification.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
