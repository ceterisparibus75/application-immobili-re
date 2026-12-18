import { Users } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Gestion locative | Centre d'aide",
  alternates: { canonical: "/aide/locatif" },
};

export default function LocatifPage() {
  return (
    <HelpPageLayout
      slug="locatif"
      icon={<Users className="h-6 w-6" />}
      title="Gestion locative"
      description="Baux, locataires, révisions de loyer, charges, provisions et contacts : tout pour gérer vos locations au quotidien."
    >
      <HelpSection id="baux" title="Gestion des baux">
        <p>
          Le bail est le contrat qui lie un locataire à un lot. La page <strong>Baux</strong> affiche deux sections : les baux actifs (en cours) et les baux terminés (résiliés, expirés).
        </p>
        <p>
          Le tableau récapitulatif présente pour chaque bail : le nom du locataire, le loyer mensuel HT, la fréquence de paiement, le type de bail et son statut. Le nombre de baux actifs et le total des loyers mensuels portent sur tous les baux correspondant aux critères, toutes pages confondues.
        </p>
        <p>
          La barre au-dessus de la liste permet de rechercher un locataire, un lot, un immeuble, une ville ou un numéro de bail, de filtrer par statut, immeuble et type de bail, et de trier (statut, début, fin, loyer, locataire). La liste est découpée en pages ; l'adresse reprend vos critères, vous pouvez la partager ou y revenir avec le bouton retour. <strong>Exporter CSV</strong> exporte tous les baux correspondant aux critères.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous avez 5 baux actifs totalisant 4 250 &euro;/mois de loyers : un bail habitation (950 &euro;), un meublé (780 &euro;), un commercial 3/6/9 (1 500 &euro;), un professionnel (620 &euro;) et un bail mixte (400 &euro;). Le tableau affiche chaque bail avec un badge de couleur pour le type et le statut.
          </p>
        </div>

        <p className="font-semibold text-foreground mt-6 mb-2">Types de baux disponibles :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Habitation</strong> : bail d'habitation classique (loi du 6 juillet 1989)</li>
          <li><strong>Meublé</strong> : bail de location meublée</li>
          <li><strong>Commercial 3/6/9</strong> : bail commercial avec renouvellement triennal</li>
          <li><strong>Commercial dérogatoire</strong> : bail de courte durée (max. 3 ans)</li>
          <li><strong>Professionnel</strong> : bail pour professions libérales</li>
          <li><strong>Mixte</strong> : bail combinant habitation et activité professionnelle</li>
          <li><strong>Saisonnier</strong> : bail de courte durée pour location saisonnière</li>
        </ul>

        <p className="font-semibold text-foreground mt-6 mb-2">Statuts d'un bail :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong className="text-success">En cours</strong> : bail actif, loyer dû</li>
          <li><strong className="text-danger">Résilié</strong> : locataire sorti (bail terminé par le locataire ou le bailleur) ; ce statut ne s'obtient que par la sortie du locataire</li>
          <li><strong className="text-info">Renouvelé</strong> : bail reconduit</li>
          <li><strong className="text-warning">En négociation</strong> : conditions en cours de discussion</li>
          <li><strong className="text-danger">Contentieux</strong> : litige en cours</li>
        </ul>

        <InfoBox type="info">
          Le changement de locataire en cours de bail se traite depuis l'onglet <strong>Vie du bail</strong>. Il conserve le même bail, enregistre le nouveau titulaire et garde l'historique de l'ancien locataire.
        </InfoBox>

        <InfoBox type="info">
          <strong>Lots secondaires et immeubles :</strong> au bail complet, les lots secondaires proposés sont ceux de l'immeuble du lot principal. Si vous changez d'immeuble, les lots secondaires de l'ancien immeuble sont retirés et un message l'indique. Pour rattacher volontairement des lots de plusieurs immeubles au même bail, cochez <strong>Associer des lots de plusieurs immeubles</strong> (au bail rapide, la case apparaît dès que les lots cochés sont dans plusieurs immeubles) ; sans cette case, la création est refusée. Un lot déjà loué par un autre bail actif est refusé, même si deux créations ont lieu en même temps.
        </InfoBox>

        <InfoBox type="info">
          <strong>Date de fin :</strong> elle est égale à la date de début plus la durée, ramenée au dernier jour du mois si ce jour n'existe pas (bail d'un mois commençant le 31 janvier : fin le 28 février ; bail de 3 ans commençant le 1er janvier 2026 : échéance au 1er janvier 2029).
        </InfoBox>

        <InfoBox type="info">
          <strong>Numéro de bail :</strong> chaque bail reçoit à sa création un numéro <span className="font-mono">PRÉFIXE-ANNÉE-NUMÉRO</span>, par exemple <span className="font-mono">ORC-2026-0028</span>. Le préfixe est propre à chaque société : réglez-le dans <strong>Sociétés › Modifier la société › Numérotation des baux</strong> (administrateur de la société). Il compte de 2 à 10 caractères, lettres majuscules et chiffres, sans espace ni tiret ; l'aperçu « Prochain bail » montre le numéro que recevra le prochain bail. Tant qu'aucun préfixe n'est enregistré, l'application utilise celui qu'elle propose à partir du nom de la société : formes juridiques (SCI, SARL, SAS…) et petits mots (de, la, les, et…) retirés, puis les initiales des mots restants (« MTG Holding » → <span className="font-mono">MH</span>) ou, s'il n'en reste qu'un, ses trois premières lettres (« SCI Les Orchidées » → <span className="font-mono">ORC</span>). La suite des numéros repart à 1 chaque 1er janvier et continue si vous changez de préfixe en cours d'année. Deux baux créés en même temps reçoivent toujours deux numéros différents. <strong>Les baux déjà numérotés gardent leur numéro</strong> : il figure peut-être déjà sur des documents envoyés.
        </InfoBox>

        <InfoBox type="tip">
          Brouillon automatique : pendant la saisie d'un <strong>bail complet</strong>, votre saisie est conservée sur cet appareil. Si vous quittez la page avant d'avoir créé le bail, un bandeau vous propose de <strong>Reprendre le brouillon</strong> ou de l'<strong>Ignorer</strong> à votre retour. Le brouillon est propre à votre compte et à la société active, supprimé dès la création du bail, à la déconnexion, ou au bout de 30 jours.
        </InfoBox>
      </HelpSection>

      <HelpSection id="fiche-bail" title="Fiche bail détaillée">
        <p>
          En cliquant sur un bail, vous accédez à sa fiche complète, organisée en colonnes :
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Informations générales</p>
            <p>Type de bail, fréquence de paiement, dates de début et fin, durée, période de franchise, pas-de-porte, clause de travaux du locataire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Loyer et finances</p>
            <p>Loyer de base HT, loyer actuel HT (si révisé), TVA applicable, dépôt de garantie. Si le bail est indexé : type d'indice (IRL/ILC/ILAT), valeur de référence, trimestre et fréquence de révision.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Provisions sur charges et taxes</p>
            <p>Charges provisionnelles mensuelles avec détail par catégorie. La régularisation annuelle compare le provisionné au réel.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Révisions de loyer</p>
            <p>Historique de toutes les révisions avec possibilité de valider ou rejeter chaque révision proposée.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Avenants</p>
            <p>Liste des modifications apportées au bail après sa signature (changement de loyer, de clause, etc.).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Vie du bail</p>
            <p>Statut du bail, résiliation, renouvellement, négociation, contentieux, changement de locataire, titulaires successifs, événements juridiques et états des lieux.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Documents</p>
            <p>PDF du bail, signature électronique, avenants et documents GED rattachés au bail.</p>
          </div>
        </div>
        <InfoBox type="info">
          La facturation détaillée a été regroupée dans la fiche locataire. Cela permet de suivre le compte du titulaire, ses factures, paiements, avoirs et reprises de solde au même endroit.
        </InfoBox>
      </HelpSection>

      <HelpSection id="vie-bail" title="Vie du bail et changement de locataire">
        <p>
          L'onglet <strong>Vie du bail</strong> centralise tout ce qui arrive au bail après sa création : statut, événements, états des lieux et titulaires successifs.
        </p>
        <HelpStep number={1} title="Ouvrir l'onglet Vie du bail">
          <p>Depuis la fiche d'un bail, cliquez sur <strong>Vie du bail</strong>. Vous y retrouvez les actions de statut et l'historique des événements.</p>
        </HelpStep>
        <HelpStep number={2} title="Changer le titulaire du bail">
          <p>Cliquez sur <strong>Changer le locataire</strong>, sélectionnez le nouveau locataire, indiquez la date d'effet et la nature du changement : cession du fonds, cession du droit au bail, substitution, fusion ou autre.</p>
        </HelpStep>
        <HelpStep number={3} title="Contrôler l'historique">
          <p>L'ancien titulaire est clôturé à la date d'effet, le nouveau devient titulaire actuel à cette date, et un événement de cession est ajouté à la chronologie. Le bail conserve son numéro et sa durée initiale. Un changement à date d'effet future reste programmé : le titulaire actuel ne change que le jour de la date d'effet.</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            La société Alpha cède son fonds de commerce à la société Beta le 01/05/2026. Vous ouvrez le bail commercial, onglet Vie du bail, cliquez sur Changer le locataire, choisissez Beta et renseignez la date d'effet. Le bail reste le même, mais l'historique indique Alpha jusqu'au 01/05/2026 puis Beta comme titulaire actuel.
          </p>
        </div>
        <p>
          Un événement juridique résolu ou classé porte toujours sa date de résolution : posée au moment où il passe à ce statut (ou dès sa création s&apos;il est créé résolu), elle est conservée si vous corrigez ensuite son commentaire. Un événement rouvert (ouvert ou en cours) perd sa date et son commentaire de résolution. L&apos;événement « Sortie du locataire » suit la même règle : il est résolu à la date où le dépôt de garantie est entièrement restitué et rouvert si un reste à restituer réapparaît.
        </p>
        <InfoBox type="warning">
          Les factures déjà émises restent attachées à l'ancien locataire. Chaque appel de loyer est adressé au titulaire de la période facturée : un changement enregistré le 22/12/2026 avec effet au 01/03/2027 laisse janvier et février 2027 à l'ancien locataire. Une période qui contient la date d'effet donne deux appels, chacun au prorata des jours de son titulaire. La régularisation des charges d'une année revient aux titulaires de cette année, au prorata de leurs jours ; le décompte indique « Titulaire de la période ».
        </InfoBox>
      </HelpSection>

      <HelpSection id="locataires" title="Gestion des locataires">
        <p>
          La page <strong>Locataires</strong> affiche un tableau paginé avec recherche et filtres avancés.
        </p>
        <p>
          Recherchez par nom, raison sociale ou email (plusieurs mots doivent tous être trouvés), filtrez par statut (actif ou inactif), complétude du dossier, type (particulier ou société) et accès au portail, puis triez par nom, risque, dernière connexion au portail ou date de création : le tri porte sur tous les locataires, pas seulement sur la page affichée. Le regroupement (immeuble, risque, dossier, assurance) organise la page affichée. L'adresse reprend vos critères : partageable, et le bouton retour restaure la vue.
        </p>
        <p>
          Le tableau affiche pour chaque locataire : nom (avec avatar), type d'entité, loyer total cumulé sur tous ses baux, localisation (immeuble + lots), statut d'assurance et indicateur de risque.
        </p>
        <p>
          La fiche locataire propose désormais deux onglets distincts : <strong>Facturation</strong> pour retrouver, filtrer, valider et dupliquer les pièces de facturation du locataire, et <strong>Compte locataire</strong> pour le solde, les paiements, les avoirs et les mouvements historiques importés.
        </p>
        <p>
          Elle affiche aussi un bloc <strong>Documents</strong> avec le nombre de pièces rattachées au locataire, un accès direct à la GED filtrée et un raccourci pour ajouter un document déjà associé à ce locataire.
        </p>

        <p className="font-semibold text-foreground mt-6 mb-2">Indicateurs de risque :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong className="text-success">Fiable</strong> : paiements à jour, assurance valide</li>
          <li><strong className="text-warning">Vigilance</strong> : retards de paiement ponctuels ou assurance expirant</li>
          <li><strong className="text-danger">Risque</strong> : impayés récurrents, assurance expirée</li>
        </ul>

        <HelpStep number={1} title="Créer un locataire">
          <p>Cliquez sur <strong>Nouveau locataire</strong>. Renseignez l'identité (personne physique : nom, prénom, date de naissance ; personne morale : raison sociale, SIRET), les coordonnées (email, téléphone) et l'adresse.</p>
        </HelpStep>
        <HelpStep number={2} title="Documents du locataire">
          <p>Joignez les pièces justificatives : pièce d'identité, justificatif de domicile, attestation d'assurance, fiches de paie, etc. L'assurance est suivie avec alerte d'expiration automatique.</p>
          <p className="mt-2">Le locataire dépose lui-même son attestation d'assurance depuis le portail, en indiquant obligatoirement sa date d'échéance : c'est cette date qui déclenche les relances avant expiration. Une nouvelle attestation remplace la précédente, avec sa propre échéance, et l'ancien fichier est supprimé. Une attestation déposée avant cette règle, sans date, apparaît « Échéance à renseigner » dans la colonne Assurance de la liste des locataires : saisissez vous-même la date depuis la carte « Attestation d'assurance » de la fiche du locataire (bouton « Ouvrir l'attestation » pour la lire), ou laissez faire la relance : le locataire reçoit un courriel l'invitant à la redéposer avec sa date, au plus une fois par mois. La même carte permet de corriger une échéance mal saisie (mêmes contrôles qu'au portail : date ni passée, ni à plus de 3 ans). Le locataire consulte son attestation depuis le portail à tout moment (le lien ne périme plus).</p>
          <p className="mt-2">Tout autre document que le locataire envoie depuis le portail (justificatif, courrier, RIB…) arrive dans la GED avec la catégorie <strong>Transmis par le locataire</strong>, rattaché à sa fiche et à son bail en cours. Les administrateurs et gestionnaires de la société reçoivent une notification qui ouvre directement le document. Si l'envoi échoue, le locataire voit un message d'erreur et le document n'est pas considéré comme transmis.</p>
          <p className="mt-2">Le contrat de bail et les documents que vous rattachez au locataire ou à son bail sont consultables depuis son portail à tout moment : le fichier est relu à chaque ouverture, le lien ne périme plus (seule la dernière version d'un document est proposée ; un document mis à la corbeille n'est plus accessible).</p>
          <p className="mt-2">Dans son portail, le locataire retrouve ses factures et avoirs : une facture dont l'échéance est passée et qui n'est pas entièrement réglée s'affiche <strong>En retard</strong> dès le lendemain de l'échéance, même si la relance n'a pas encore été envoyée (avant, elle restait « En attente »). Chaque PDF n'est accessible qu'au locataire connecté à qui il est adressé ; un lien ouvert sans être connecté au portail est refusé. Les tailles de fichiers sont affichées en Ko ou Mo avec une virgule (« 0,8 Ko », « 1,2 Mo »), et les onglets de la page Documents se parcourent au clavier avec les flèches.</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="revisions" title="Révisions de loyer">
        <p>
          Les révisions sont calculées automatiquement à partir des indices INSEE (IRL pour l'habitation, ILC pour le commerce, ILAT pour les bureaux). L'application récupère les indices chaque trimestre et propose les révisions lorsqu'elles sont dues.
        </p>
        <HelpStep number={1} title="Consultez les révisions en attente">
          <p>Allez dans <strong>Révisions</strong>. L'onglet <strong>Suivi des révisions</strong> liste les révisions dues avec le loyer actuel, le nouveau loyer calculé et le pourcentage d'augmentation ; l'onglet <strong>Historique</strong> reprend les révisions validées, rejetées ou renoncées, et l'onglet <strong>Indices INSEE</strong> les valeurs et historiques des indices utilisés par vos baux.</p>
        </HelpStep>
        <HelpStep number={2} title="Validez ou rejetez">
          <p>Pour chaque révision, vous pouvez <strong>Valider</strong> (le loyer est mis à jour automatiquement) ou <strong>Rejeter</strong> (le loyer reste inchangé). Un historique complet est conservé.</p>
        </HelpStep>
        <div className="rounded-lg border p-4">
          <p className="font-semibold text-foreground mb-1">Notifier la révision au locataire</p>
          <ul className="list-disc pl-5 space-y-1 text-sm">
            <li><strong>Notifier</strong> envoie un email avec le courrier PDF et conserve une preuve d&apos;envoi. Chaque envoi garde son propre PDF : un renvoi ne remplace jamais le courrier d&apos;un envoi précédent.</li>
            <li><strong>Habitation</strong> : le premier email vaut demande ; la révision ne prend pas effet avant sa date.</li>
            <li><strong>Révision triennale</strong> : l&apos;email est seulement informatif. La demande se fait par lettre recommandée avec AR ou par acte de commissaire de justice ; enregistrez-la ensuite avec <strong>Marquer notifiée</strong>. Exemple : email le 10 septembre, lettre recommandée présentée le 25 : la date retenue est celle du 25, jamais celle de l&apos;email.</li>
            <li><strong>Courrier triennal avant la demande</strong> : tant qu&apos;aucune demande n&apos;est enregistrée, le courrier joint à l&apos;email (et le lien <strong>Courrier d&apos;information</strong>) s&apos;intitule « Information de révision triennale » et ne donne pas de date d&apos;effet chiffrée : il indique que le nouveau loyer sera dû à compter de la demande formée par lettre recommandée avec AR ou par acte extrajudiciaire (art. R. 145-20 du Code de commerce). Pour la lettre recommandée ou l&apos;acte, utilisez le lien <strong>Demande (LRAR ou acte)</strong> : ce courrier garde le titre « Demande de révision triennale du loyer » et sa date.</li>
            <li><strong>Habitation : révision validée sans demande, date d&apos;effet passée</strong> (nouvelle demande datée). Exemple : échéance au 1er septembre 2026, révision validée le 25 août, aucune demande faite. Le 10 septembre, le bouton <strong>Nouvelle demande</strong> ouvre une fenêtre qui affiche le calcul avant l&apos;envoi : loyer avant révision, loyer révisé (inchangé, l&apos;indice reste celui prévu au bail), date d&apos;effet actuelle (01/09/2026) et nouvelle date d&apos;effet (10/09/2026). L&apos;email et le courrier PDF valent alors demande datée du 10 septembre, et la révision prend effet à cette date (art. 17-1 de la loi du 6 juillet 1989) : aucune phrase rétroactive. Le loyer révisé n&apos;étant dû qu&apos;à compter de la demande, les appels de loyer déjà émis depuis le 1er septembre sont signalés « à régulariser » dès que la nouvelle date d&apos;effet change le montant dû, avec l&apos;écart chiffré (facturé moins dû) : par exemple, loyer passant de 1 000 € à 1 040 € par mois, septembre facturé 1 040 € alors que sont dus 9 jours à 1 000 € et 21 jours à 1 040 €, soit 1 028 € : écart de + 12 € (trop facturé) à régulariser. L&apos;écart est toujours le montant facturé moins le montant dû après la nouvelle date d&apos;effet, recalculé par l&apos;application : les lignes ajoutées à la main sur l&apos;appel entrent donc dans l&apos;écart (vérifiez-les avant de régulariser). Un écart négatif est aussi signalé, comme « reste dû » : par exemple, septembre émis à l&apos;ancien loyer de 1 000 € avant la validation de la révision, puis demande du 15 septembre : sont dus 14 jours à 1 000 € et 16 jours à 1 040 €, soit 1 021,33 €, écart de − 21,33 € : reste dû 21,33 €. Un appel dont le montant dû n&apos;a pas pu être calculé est signalé de même (« montant dû non calculable », à vérifier). Si un avoir a déjà été émis pour l&apos;appel, la mention « un avoir a déjà été émis pour cet appel : écart à vérifier » s&apos;ajoute : l&apos;avoir n&apos;est pas déduit, et l&apos;appel n&apos;entre pas dans l&apos;écart total, qui le signale à part ; il en va de même d&apos;un appel au montant dû non calculable, même quand le total des autres appels est nul. Aucune correction automatique : voir <strong>Impact facturation</strong>. Le lien <strong>Courrier PDF</strong> applique les mêmes contrôles que l&apos;envoi : s&apos;ils échouent, aucun courrier n&apos;est produit : l&apos;onglet ouvert par le lien affiche alors une réponse technique brute (texte entre accolades), dont la rubrique « message » donne le motif ; fermez cet onglet et corrigez la révision. La demande est refusée, avec le motif, si elle vient plus d&apos;un an après l&apos;échéance : dans l&apos;exemple, le dernier jour possible est le 1er septembre 2027 ; au-delà, le bailleur est réputé avoir renoncé à cette révision. Si une demande a bien été faite au plus tard le 1er septembre, enregistrez-la plutôt avec <strong>Marquer notifiée</strong>. Le délai d&apos;un an expire le même quantième : échéance au 01/09/2026, dernier jour le 01/09/2027 inclus (jour de Paris).</li>
            <li><strong>Triennale : révision validée sans demande, date d&apos;effet passée</strong> : la fenêtre <strong>Notifier</strong> prévient que l&apos;email sera <strong>informatif</strong> ; il ne fixe ni date ni preuve de demande. L&apos;alerte reste affichée sur la révision jusqu&apos;au règlement à la main.</li>
            <li><strong>Marquer notifiée</strong> sur une révision déjà validée : en <strong>habitation</strong> sans demande enregistrée, une date postérieure à la date d&apos;effet (demande faite par lettre recommandée, par exemple) est acceptée et vaut nouvelle demande datée : la révision prend effet à cette date, après les mêmes contrôles que l&apos;envoi (délai d&apos;un an, logements classés F ou G, paliers de loyer) et avec les mêmes appels « à régulariser ». Exemple : effet au 1er septembre, lettre recommandée du 9 → effet au 9 septembre. Cette date est celle que vous saisissez : l&apos;application ne la prouve pas, conservez l&apos;avis de réception ou l&apos;acte. En <strong>triennale</strong>, ou si une demande est déjà enregistrée, une date postérieure à la date d&apos;effet reste refusée, car l&apos;effet ne peut pas précéder la demande. <strong>Marquer notifiée</strong> est aussi refusé, avec le motif, quand un courriel de demande a déjà été accepté par la messagerie à cette date ou avant sans être encore enregistré (utilisez <strong>Reprendre l&apos;enregistrement</strong>), quand un envoi est en cours, ou quand un envoi dont l&apos;issue est incertaine date de moins de 23 heures (attendez sa confirmation ou utilisez <strong>Renvoyer</strong>) ; au-delà de 23 heures, la date saisie est acceptée avec un avertissement rappelant que le courriel incertain a pu partir.</li>
            <li><strong>Courriel refusé par la messagerie</strong> (adresse invalide, refus du prestataire) : le message « Courriel refusé par la messagerie, rien n&apos;a été envoyé ni enregistré » s&apos;affiche ; aucun courrier n&apos;est conservé pour cet envoi. Corrigez la cause puis renvoyez.</li>
            <li><strong>Issue incertaine</strong> (coupure, délai dépassé, réponse illisible ou erreur du serveur de la messagerie) : la révision affiche « Envoi en attente de confirmation » avec l&apos;heure jusqu&apos;à laquelle <strong>Renvoyer</strong> reprend le même envoi, puis « à vérifier » dès que ce délai de 23 heures est passé ; le courriel a pu partir. Consultez sa preuve dans <strong>Documents › Preuves d&apos;envoi</strong> : s&apos;il est confirmé, le bouton <strong>Reprendre l&apos;enregistrement</strong> apparaît sur la révision. Pour l&apos;adresser malgré tout, utilisez <strong>Renvoyer</strong> (un simple « Notifier » est refusé) : dans les 23 heures qui suivent l&apos;envoi incertain, le renvoi reprend exactement le même envoi (même contenu, même courrier, même expéditeur) et la messagerie écarte le doublon si le premier est parti, le locataire ne reçoit donc qu&apos;un courriel ; au-delà de 23 heures, <strong>Renvoyer</strong> adresse un nouvel envoi (la messagerie ne garde la trace d&apos;un envoi que 24 heures : l&apos;heure restante sert de marge). Quand la reprise est acceptée, la demande reste datée du jour de l&apos;envoi d&apos;origine, même si la reprise part le lendemain. Les contrôles d&apos;une nouvelle demande datée (délai d&apos;un an, logements classés F ou G, paliers de loyer) sont refaits au jour de la reprise : une demande partie de façon incertaine le dernier jour du délai d&apos;un an ne peut pas être reprise le lendemain (refus, avec le motif, comme le serait un nouvel envoi) ; vérifiez alors sa preuve d&apos;envoi, et s&apos;il est confirmé utilisez <strong>Reprendre l&apos;enregistrement</strong>. Seule limite restante : si le premier envoi n&apos;était en réalité jamais parti, c&apos;est la reprise qui adresse le courriel, et la date de la demande (pour une nouvelle demande datée, la date d&apos;effet) peut être d&apos;un jour antérieure à son départ réel. Que la confirmation vienne de la reprise ou de la messagerie elle-même, le courrier n&apos;est jamais classé deux fois dans les documents du bail et l&apos;enregistrement n&apos;est inscrit qu&apos;une fois au journal. Si le classement échoue (panne passagère), ou si le document du courrier est mis à la corbeille, le courrier reste rattaché à la révision (lien <strong>Courrier envoyé</strong>) et la révision affiche « Courrier à classer dans les documents » avec le bouton <strong>Classer le courrier</strong> (réservé aux utilisateurs qui peuvent modifier, absent en lecture seule ; disponible aussi sur un bail résilié) ; le classement crée un nouveau document, celui de la corbeille n&apos;est pas touché. <strong>Reprendre l&apos;enregistrement</strong> le classe aussi. Quand les données d&apos;un ancien locataire sont effacées (RGPD), les courriers de révision qui lui ont été adressés sont supprimés, y compris sur un bail cédé depuis, et le lien vers le courrier disparaît de la révision et de la preuve d&apos;envoi ; la preuve garde ses empreintes. Un courrier adressé à un autre locataire du même bail (avant une cession) n&apos;est pas touché. Dans le journal des actions, son nom (personne physique) est remplacé par « Locataire anonymisé », et le nom de ses fichiers par « [fichier effacé] » (fichier supprimé) ou « [pièce conservée] » (facture, quittance ou document gardé) ; voir l&apos;aide Sécurité. Si l&apos;enregistrement de la demande échoue, le message le dit et <strong>Reprendre l&apos;enregistrement</strong> reste affiché ; si plusieurs <strong>Renvoyer</strong> ou <strong>Reprendre l&apos;enregistrement</strong> partent en même temps, les autres indiquent que l&apos;envoi est déjà pris en compte ou en cours d&apos;enregistrement. Si la messagerie signale que l&apos;envoi d&apos;origine est encore en cours de traitement, ou que le contenu ne correspond plus à celui d&apos;origine, rien n&apos;est envoyé et le motif s&apos;affiche.</li>
            <li>Si l&apos;email est parti mais que son enregistrement n&apos;a pas abouti, un message vous le dit : <strong>ne renvoyez pas</strong> le courrier, cliquez sur <strong>Reprendre l&apos;enregistrement</strong>. Le bouton reste affiché, même après rechargement de la page, tant que l&apos;envoi n&apos;est pas enregistré sur la révision.</li>
            <li>Deux envois simultanés de la même révision sont impossibles : le second est refusé, sans rien envoyer, tant que le premier est en préparation ou attend la réponse de la messagerie (message « envoi en cours », y compris pour <strong>Renvoyer</strong>), puis pendant dix minutes après un envoi accepté. Un envoi resté en préparation plus de dix minutes, sans jamais être transmis à la messagerie, est considéré comme abandonné (il n&apos;apparaît pas dans les preuves d&apos;envoi) ; un envoi transmis dont l&apos;issue est incertaine n&apos;est jamais considéré comme abandonné (voir ci-dessus). Pour adresser de nouveau une notification déjà envoyée, utilisez <strong>Renvoyer</strong>.</li>
            <li><strong>Renvoyer</strong> est refusé quand une demande déjà acceptée par la messagerie n&apos;est pas encore enregistrée sur la révision : un nouvel envoi adresserait une seconde demande, à une autre date. Utilisez <strong>Reprendre l&apos;enregistrement</strong>.</li>
            <li>Un envoi qui commence juste avant minuit garde une seule date : celle du début de l&apos;envoi (jour de Paris) date le courrier, la demande et, en nouvelle demande datée, la date d&apos;effet.</li>
          </ul>
        </div>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret — Calcul d'une révision IRL :</p>
          <p className="text-sm">
            Bail habitation, loyer de base 850 &euro;, indexé IRL T2. IRL T2 2025 = 142,25 (ancien indice), IRL T2 2026 = 144,60 (nouvel indice). Nouveau loyer = 850 &times; (144,60 / 142,25) = <strong>864,05 &euro;</strong> (+1,65%). L'application affiche cette révision dans la page Révisions. Vous validez d'un clic, et le nouveau loyer s'applique sur la prochaine facture.
          </p>
        </div>
        <InfoBox type="tip">
          Les indices sont mis à jour automatiquement le 1er de chaque mois via l'API INSEE. Consultez-les dans <strong>Révisions</strong>, onglet <strong>Indices INSEE</strong>. Si une révision a été oubliée, la prochaine révision proposée couvre la dernière échéance passée et absorbe les précédentes.
        </InfoBox>
        <div className="rounded-lg border p-4">
          <p className="font-semibold text-foreground mb-1">Bail à taux fixe : « Taux fixe appliqué »</p>
          <p>Pour un bail indexé à taux fixe, le champ <strong>Taux fixe appliqué</strong> (création et modification du bail, affiché seulement quand l&apos;indice est « taux fixe ») précise comment le taux s&apos;applique lorsque la révision n&apos;est pas annuelle :</p>
          <ul className="list-disc pl-6 space-y-1 mt-1">
            <li><strong>À chaque révision</strong> (réglage par défaut, celui de tous les baux existants) : le taux s&apos;applique une fois par révision, quelle que soit la fréquence. 3 % tous les 2 ans : 1 000 € deviennent 1 030 €.</li>
            <li><strong>Par année écoulée (capitalisé)</strong> : le taux annuel est capitalisé sur la durée entre deux révisions. 3 % tous les 2 ans : 1 000 € deviennent 1 060,90 €.</li>
          </ul>
          <p className="mt-1">Pour une révision annuelle, les deux réglages donnent le même loyer. Le réglage est utilisé par la révision proposée, le simulateur et le suivi des écarts d&apos;indexation.</p>
        </div>
        <div className="rounded-lg border p-4">
          <p className="font-semibold text-foreground mb-1">Simulateur d&apos;indexation (fiche du bail)</p>
          <p>Le simulateur projette le loyer sur 1 à 9 ans avec les mêmes règles que la révision réelle :</p>
          <ul className="list-disc pl-6 space-y-1 mt-1">
            <li><strong>Dates contractuelles</strong> : chaque hausse tombe à l&apos;échéance du bail, calculée depuis sa date d&apos;origine. Une échéance proche (moins de 30 jours) reste à sa date : au 16 décembre 2026, une révision prévue au 1er janvier 2027 apparaît au 1er janvier 2027, puis au 1er janvier 2028 et 2029 (3 hausses sur 3 ans). Un bail signé un 29 février est révisé le 28 février les années ordinaires et le 29 février les années bissextiles. Une échéance passée non encore préparée apparaît à sa date, avec la mention « échéance non traitée ».</li>
            <li><strong>Taux fixe</strong> : le simulateur suit le réglage <strong>Taux fixe appliqué</strong> du bail, exactement comme la révision proposée puis facturée. « À chaque révision » : le taux est appliqué une fois par révision, quelle que soit la fréquence (3 % tous les 24 mois : 1 000 € deviennent 1 030 €) ; le courrier de révision l&apos;écrit « Taux fixe contractuel de 3 % à chaque révision (révision tous les 24 mois) ». « Par année écoulée » : le taux annuel est capitalisé sur la durée entre deux révisions (1 000 € deviennent 1 060,90 €) ; le courrier écrit « Taux fixe contractuel de 3 % par année écoulée (capitalisé) (révision tous les 24 mois) ». Le simulateur l&apos;écrit de la même façon : le champ s&apos;intitule « Taux fixe appliqué à chaque révision (%) » ou « Taux fixe annuel, capitalisé (%) », et le récapitulatif indique « +3,00 % par révision (révision tous les 24 mois, soit +1,49 % par an en équivalent annuel) » ou « +3,00 % par an, capitalisé entre deux révisions ». La mention « par an » est réservée au taux annuel.</li>
            <li><strong>Saisie des hypothèses</strong> : la variation et la valeur locative se saisissent au format français (« 4,5 », « 4,5 % », « 1 500,00 », « 1 500 € »). Un champ vide reprend la valeur par défaut (indiquée dans le récapitulatif) ; une saisie illisible affiche un message et la simulation précédente reste affichée, jamais un calcul avec la valeur par défaut à votre insu.</li>
            <li><strong>Logement classé F ou G</strong> : la révision du loyer n&apos;est pas applicable (art. 17-1, III de la loi du 6 juillet 1989, <a className="underline" href="https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043977085" target="_blank" rel="noopener noreferrer">Légifrance</a> ; aussi pour les meublés de résidence principale, art. 25-9, <a className="underline" href="https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043977076" target="_blank" rel="noopener noreferrer">Légifrance</a>). Le gel vise les baux conclus, renouvelés ou tacitement reconduits à partir du 24 août 2022, et après le 1er juillet 2024 en Guadeloupe, Martinique, Guyane, à La Réunion et à Mayotte (art. 159, IV de la loi du 22 août 2021, <a className="underline" href="https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000043957920" target="_blank" rel="noopener noreferrer">Légifrance</a>). Le contrat retenu est celui en cours à la date d&apos;effet de la révision : début du bail, dernier renouvellement enregistré ou dernière reconduction tacite (calculée depuis la date de fin du bail : 3 ans pour un bail vide d&apos;un bailleur personne physique ou assimilé, 6 ans pour un bailleur personne morale, 1 an pour un meublé), avec le code postal de l&apos;immeuble. Un bail conclu avant le 24 août 2022 et pas encore reconduit peut donc encore être révisé ; le simulateur indique alors la date à partir de laquelle le loyer sera gelé. Limite : la date de conclusion retenue est la date de prise d&apos;effet du bail (aucune date de signature n&apos;est enregistrée) ; un bail signé avant le 24 août 2022 qui prend effet après cette date est traité comme conclu après, donc gelé. Quand le gel s&apos;applique, aucune hausse n&apos;est projetée ; une proposition de hausse en attente est signalée « Proposition de révision à réexaminer » : rejetez-la. Sa validation, seule ou groupée, est refusée avec le message « Hausse non applicable : logement classé F ou G (art. 17-1, III, loi du 6 juillet 1989) » ; une proposition sans hausse ou à la baisse reste validable.</li>
            <li><strong>Seuil de 25 % (art. L. 145-39, échelle mobile)</strong> : l&apos;alerte du simulateur suit exactement celle de la révision proposée et du courrier : elle apparaît dès que le loyer dépasse, même d&apos;un centime, le loyer de la dernière fixation augmenté de 25 % (fixation 1 000,03 € : seuil 1 250,0375 €, un loyer de 1 250,04 € le dépasse).</li>
            <li><strong>Proposition de révision à recalculer</strong> : si le loyer a changé depuis la préparation d&apos;une révision en attente (avenant, autre révision), le simulateur l&apos;ignore, part du loyer actuel et affiche « Proposition de révision à recalculer » ; rejetez-la puis recalculez la révision.</li>
            <li><strong>Bail qui n&apos;est plus en cours</strong> (résilié, renouvelé, en contentieux…) : aucune révision n&apos;est possible, la fiche affiche « Simulation d&apos;indexation indisponible : le bail n&apos;est plus en cours » à la place du simulateur.</li>
          </ul>
        </div>
      </HelpSection>

      <HelpSection id="charges" title="Charges et provisions">
        <p>
          Le module <strong>Charges</strong> vous permet de suivre toutes les dépenses liées à vos immeubles : charges de copropriété, taxes foncières, assurances, entretien, etc.
        </p>
        <p>
          Chaque charge est classée par catégorie et par nature : <strong>exploitant</strong> (à la charge du propriétaire) ou <strong>récupérable</strong> (refacturable au locataire).
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Bibliothèque de charges</p>
            <p>Créez des modèles de charges récurrentes pour gagner du temps. Définissez la catégorie, la nature, le fournisseur par défaut et le montant habituel.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comptes rendus</p>
            <p>Générez des décomptes annuels par locataire, immeuble ou catégorie, utiles pour la régularisation annuelle des charges. Les périodes d'occupation partielles sont prises en compte quand un locataire entre ou sort en cours d'année.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Clés de répartition</p>
            <p>Une clé personnalisée attribue une part en pourcentage à chaque lot de l'immeuble. La somme des parts doit faire exactement 100 % : le formulaire affiche la somme et l'écart, et le bouton <strong>Normaliser</strong> ramène les parts à 100 %. Un lot ajouté à l'immeuble après l'enregistrement de la clé apparaît à 0 % avec la mention « Nouveau lot : à répartir », et la régularisation signale toute clé qui ne couvre pas tous les lots. Chaque charge est répartie au centime près : la somme des parts des lots est égale à la charge.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Budget et détail par locataire</p>
            <p>Le budget des charges et le détail par locataire affichent les <strong>provisions appelées</strong> : les montants du décompte finalisé de l'année quand il existe, sinon les provisions figurant sur les appels de loyer émis (dernière échéance de sortie comprise), sur la seule période d'occupation du bail. Un bail résilié ne compte plus de provisions après sa sortie, même si sa provision est restée active.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Preuve d'envoi</p>
            <p>L'envoi d'un décompte annuel par email crée une preuve avec statut de livraison, empreinte du PDF joint et attestation exportable depuis <strong>Documents et réglages › Preuves d'envoi</strong>. Un envoi refusé ou signalé en échec reste visible sur la page des décomptes (badge rouge « Échec », motif au survol).</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="contacts" title="Carnet de contacts">
        <p>
          Le module <strong>Contacts</strong> centralise tous vos interlocuteurs : prestataires, notaires, experts, syndics, agences et autres.
        </p>
        <p>
          Les contacts sont affichés sous forme de cartes classées par type, avec un code couleur par catégorie. Vous pouvez rechercher et filtrer par type ou par spécialité.
        </p>
        <p>
          Le bouton <strong>Synchroniser les locataires</strong> importe automatiquement tous les locataires actifs dans le carnet de contacts, pour les retrouver facilement.
        </p>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur la gestion locative">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment résilier un bail ?</p>
            <p>Sur la fiche du bail, cliquez sur <strong>Résilier / Sortie du locataire</strong> dans le bloc <strong>Sortie du locataire</strong> (le choix <strong>Résilier le bail</strong> de l'onglet <strong>Vie du bail</strong> ouvre la même fenêtre). Indiquez la date de remise des clés et si l'état des lieux de sortie est conforme : le bail passe en « Résilié », les lots redeviennent vacants, la dernière échéance est facturée au prorata des jours occupés (brouillon à valider) et la date limite de restitution du dépôt de garantie est calculée. Le statut « Résilié » ne peut plus être choisi depuis la page de modification du bail.</p>
            <p><strong>Sortie à une date future</strong> (par exemple la date prévue par le congé) : la sortie est <strong>programmée</strong>. La fiche affiche « Sortie programmée au JJ/MM/AAAA : le bail reste actif jusqu&apos;à cette date ». Le lot reste occupé et les appels de loyer continuent d&apos;être générés ; celui de la dernière période est calculé au prorata jusqu&apos;au jour de sortie. Le jour de la sortie, le bail passe automatiquement en « Résilié » et le lot est libéré.</p>
            <p><strong>Calcul de la dernière échéance</strong> : il suit exactement les règles des appels de loyer habituels. Une entrée dans la même période, une révision ou un avenant de loyer prenant effet dans la période et une franchise sont pris en compte. Exemple : loyer de 3 100 € HT par mois, entrée le 16 janvier, sortie le 25 janvier : 10 jours sur 31, soit 1 000 € HT. Si un brouillon existe déjà pour cette période, il est recalculé au prorata ; un brouillon d&apos;une période postérieure à la sortie est supprimé. Un avoir n&apos;est proposé que si la période a déjà fait l&apos;objet d&apos;une facture validée.</p>
            <p><strong>Changement de locataire dans la dernière période</strong> : la dernière échéance est partagée entre les titulaires, chacun au prorata de ses jours, comme les appels de loyer habituels. Exemple : loyer de 900 € HT, ancien titulaire du 1er au 15 novembre, nouveau titulaire du 16 novembre, sortie le 25 novembre : 450 € HT pour l&apos;ancien titulaire et 300 € HT pour le nouveau, soit deux brouillons. Recommencer l&apos;opération ne crée aucun doublon : chaque brouillon existant est recalculé.</p>
            <p><strong>Période facturée ailleurs</strong> : si la dernière période est marquée « facturée ailleurs » (facturée dans un autre logiciel), aucune facture de sortie n&apos;est créée, comme pour la génération habituelle des appels de loyer ; un brouillon de cette période est supprimé et la fenêtre de sortie le signale. Exemple : loyer de 900 € HT, novembre marqué facturé ailleurs, sortie le 25 novembre : aucun brouillon de 750 € HT. Une période marquée seulement en partie (du 10 au 20 novembre par exemple) reste facturée normalement.</p>
            <p>Si un brouillon de la période est validé par quelqu&apos;un d&apos;autre pendant l&apos;enregistrement de la sortie, la sortie est abandonnée et rien n&apos;est modifié. Un message l&apos;indique : rechargez la page et recommencez. La facture validée se corrige alors par un avoir.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment gérer une cession de fonds de commerce ?</p>
            <p>Ouvrez la fiche du bail, onglet <strong>Vie du bail</strong>, puis cliquez sur <strong>Changer le locataire</strong>. Sélectionnez le repreneur, indiquez la date d'effet et choisissez la nature &laquo; Cession du fonds de commerce &raquo;. Le bail n'est pas recréé : seul le titulaire actuel change.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je renouveler un bail expiré ?</p>
            <p>Non, un bail résilié ou expiré ne peut pas être réactivé. Vous devez créer un nouveau bail pour le même lot et le même locataire si nécessaire.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Pour quelle durée un bail arrivé à son terme est-il reconduit ?</p>
            <p>Sans congé, un bail d&apos;habitation vide est reconduit tacitement pour 3 ans si le bailleur est une personne physique ou un bailleur défini à l&apos;article 13 de la loi du 6 juillet 1989 (par exemple une SCI familiale), et pour 6 ans si le bailleur est une personne morale, quelle que soit la durée initiale du bail (art. 10 de la loi du 6 juillet 1989, <a className="underline" href="https://www.legifrance.gouv.fr/loda/article_lc/LEGIARTI000028806675" target="_blank" rel="noopener noreferrer">Légifrance</a>). La durée minimale d&apos;un bail vide suit la même règle : 3 ans ou 6 ans. Un meublé est reconduit pour un an ; un bail étudiant ou un bail mobilité n&apos;est pas reconduit. La qualité du bailleur est la case « Bailleur personne physique ou assimilé (art. 13, ex. SCI familiale) » de la fiche de la société (Sociétés › Modifier) : cochée d&apos;office pour une personne physique ou une entreprise individuelle, décochée pour une SCI, une SARL ou une SAS ; une SCI familiale se coche à la main. Elle sert à la date de fin affichée, aux alertes d&apos;échéance, au gel des loyers des logements classés F ou G et au contrôle de la durée à la création d&apos;un bail.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Suis-je prévenu de l'échéance d'un bail ?</p>
            <p>Oui. Une notification est envoyée à chaque utilisateur de la société un mois avant la date limite du congé, une seule fois par échéance : 7 mois avant le terme pour un bail d'habitation vide (congé du bailleur 6 mois, préavis du locataire 3 mois), un bail commercial ou professionnel (6 mois), 4 mois pour un meublé (3 mois), 19 mois pour un bail rural (18 mois). Quand la loi ne fixe pas de délai, le délai le plus long de 6 mois est retenu par prudence. Le terme pris en compte est celui de la période en cours après reconduction tacite ; un bail commercial en tacite prolongation, sans terme, n'est pas signalé. Les locations saisonnières ne sont pas concernées.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment modifier le loyer d'un bail ?</p>
            <p>Le loyer peut être modifié de deux façons : via une révision de loyer automatique basée sur les indices INSEE (IRL, ILC, ILAT), ou via un avenant au bail pour toute modification contractuelle. Un avenant de loyer peut être saisi avant sa date d'effet : les appels de loyer des périodes antérieures restent à l'ancien loyer, et une période qui contient la date d'effet est facturée au prorata des jours (ancien loyer avant, nouveau loyer ensuite), comme pour une révision.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment s'organise la page « Modifier le bail » ?</p>
            <p>Les champs sont répartis en onglets : <strong>Général</strong> (type, statut, destination), <strong>Durée et dates</strong>, <strong>Loyer</strong> (montants, fréquence, terme, TVA), <strong>Indexation</strong>, <strong>Clauses</strong> et <strong>Gestion tiers</strong>. Un seul bouton <strong>Enregistrer les modifications</strong> enregistre tous les onglets. Si une saisie est incorrecte, l'onglet concerné porte une pastille rouge et s'ouvre automatiquement à l'enregistrement.</p>
            <p className="mt-2">Le <strong>plancher</strong> et le <strong>plafond de variation par révision</strong> (onglet Indexation, et aussi à la création d'un bail complet ou d'un bail rapide, où ils sont rangés dans le bloc replié <strong>Plancher et plafond (facultatif)</strong> affiché dès qu'un indice est choisi) sont facultatifs : laissés vides, aucune borne ne s'applique. S'ils sont remplis, ils doivent être des pourcentages entre -50 et 50 (virgule acceptée) et le plancher ne peut pas dépasser le plafond ; sinon l'enregistrement est bloqué et le champ fautif signalé (au bail rapide, le bloc s'ouvre et le curseur se place sur le champ fautif).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment fonctionne la révision automatique de loyer ?</p>
            <p>La révision est basée sur les indices INSEE. La formule appliquée est : nouveau loyer = ancien loyer × (nouvel indice / ancien indice). L'application propose automatiquement la révision à la date anniversaire du bail. Vous pouvez la valider ou la rejeter.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment faire un rattrapage de révisions en retard ?</p>
            <p>Ouvrez la fiche du bail, bloc <strong>Indexation</strong>, puis cliquez sur <strong>Préparer la révision</strong>. L'application calcule une seule révision sur la dernière échéance passée, avec l'indice correspondant : les échéances plus anciennes non traitées sont absorbées, sans rappel rétroactif année par année. Vous validez ensuite la révision depuis <strong>Révisions</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter un avenant au bail ?</p>
            <p>Depuis la fiche bail, rendez-vous dans la section <strong>Avenants</strong> et cliquez sur <strong>Nouvel avenant</strong>. Renseignez l'objet de la modification, la date d'effet et les nouvelles conditions applicables. Chaque type d'avenant ne modifie que ses propres éléments : le loyer pour un avenant de loyer, la date de fin pour un avenant de durée, les deux pour un renouvellement, les lots pour un avenant de lots. Un avenant divers ou une résiliation ne change ni le loyer ni l'échéance. Un lot ajouté par avenant ne compte, pour la régularisation des charges, qu'à partir de la date d'effet ; il est refusé s'il est déjà loué par un autre bail actif à cette date. L'avenant signé est archivé puis enregistré en une seule opération : en cas d'échec rien n'est enregistré, et un nouvel envoi du même PDF ne crée pas de doublon.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment gérer le dépôt de garantie ?</p>
            <p>Le montant du dépôt de garantie est renseigné lors de la création du bail. Il est affiché sur la fiche bail et pris en compte dans les rapports financiers. Sa restitution se suit dans le bloc <strong>Sortie du locataire</strong> de la fiche bail : retenues justifiées, restitution et solde de tout compte. Le dossier n'est clos que lorsque le reste à restituer est nul : si vous supprimez une restitution déjà saisie, il est rouvert, le reste dû est recalculé et l'alerte de retard réapparaît si la date limite est dépassée. Le montant proposé pour la restitution est toujours le reste à restituer du moment : il est recalculé après chaque retenue. Exemple : dépôt de 900 €, retenue de 200 € : 700 € sont proposés. Si vous saisissez un montant supérieur au reste à restituer, l&apos;application indique le dépassement. Le locataire deviendrait débiteur de l&apos;écart : la restitution n&apos;est enregistrée qu&apos;après une confirmation explicite.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment archiver un locataire qui est parti ?</p>
            <p>Le locataire est automatiquement archivé lorsque son dernier bail est résilié. Conformément au RGPD, ses données personnelles sont conservées pendant 5 ans après sa dernière sortie effective (remise des clés), tous baux confondus, puis anonymisées. Un bail encore actif ou poursuivi après son terme, une facture non soldée, une procédure ou un dépôt de garantie non restitué, ou une activité récente (facture, paiement, document) reportent l'anonymisation.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment gérer les charges récupérables ?</p>
            <p>Dans le module <strong>Charges</strong>, créez des charges avec la nature « Récupérable ». Ces charges seront automatiquement prises en compte lors de la régularisation annuelle et refacturées au locataire concerné.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment créer une provision sur charges ?</p>
            <p>Depuis la fiche bail, rendez-vous dans la section <strong>Charges</strong> et cliquez sur <strong>Ajouter une provision</strong>. Définissez la catégorie de charge, le montant mensuel provisionné et la date d'effet. Une provision n'est appelée qu'à partir de sa date d'effet (et jusqu'à sa date de fin) : une provision de 120 € applicable en avril n'apparaît pas sur l'appel de janvier ; si la date d'effet tombe en cours de période, la provision est due au prorata des jours.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment faire la régularisation annuelle des charges ?</p>
            <p>Comparez le total des provisions appelées auprès du locataire (appels de loyer émis, dernière échéance de sortie comprise, avoirs déduits) au total réel des charges récupérables de l'année. Si le locataire n'a occupé le lot qu'une partie de l'exercice, le calcul et le compte rendu annuel tiennent compte de sa période d'occupation. Créez ensuite une facture de régularisation ou un avoir selon le solde : un seul document est créé par régularisation, même en cas de double clic ou de demande simultanée, et la seconde demande ouvre le document existant.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment prouver l'envoi du décompte annuel ?</p>
            <p>Après l'envoi, ouvrez le décompte ou le registre <strong>Documents et réglages › Preuves d'envoi</strong>. Vous y retrouvez le destinataire, les horodatages, le statut de livraison, l'empreinte du PDF et l'attestation PDF exportable.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment synchroniser les locataires dans le carnet de contacts ?</p>
            <p>Rendez-vous sur la page <strong>Contacts</strong> et cliquez sur le bouton <strong>Synchroniser les locataires</strong>. Tous les locataires actifs seront automatiquement importés dans votre carnet de contacts.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter un garant ou une caution pour un locataire ?</p>
            <p>Lors de la création du bail, vous pouvez renseigner les informations du garant : nom, prénom, adresse et profession. Ces informations sont conservées dans la fiche bail et accessibles à tout moment.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
