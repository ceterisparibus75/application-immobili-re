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
            <li><strong>Taux fixe</strong> : le simulateur suit le réglage <strong>Taux fixe appliqué</strong> du bail, exactement comme la révision proposée puis facturée. « À chaque révision » : le taux est appliqué une fois par révision, quelle que soit la fréquence (3 % tous les 24 mois : 1 000 € deviennent 1 030 €) ; le courrier de révision l&apos;écrit « Taux fixe contractuel de 3 % à chaque révision (révision tous les 24 mois) ». « Par année écoulée » : le taux annuel est capitalisé sur la durée entre deux révisions (1 000 € deviennent 1 060,90 €) ; le courrier écrit « Taux fixe contractuel de 3 % par année écoulée (capitalisé) (révision tous les 24 mois) ».</li>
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
            <p className="font-semibold text-foreground mb-1">Comment confirmer le compte rendu d'une agence de gestion ?</p>
            <p>Sur la fiche du bail en gestion tiers, page <strong>Gestion tiers</strong>, importez le compte rendu (PDF ou image) : l'application en lit la période et les montants. Une valeur que la lecture n'a pas trouvée apparaît « Non lu », dans le résultat comme dans l'historique : saisissez-la dans <strong>Vérifier ou saisir les valeurs du compte rendu</strong>, puis cliquez sur <strong>Enregistrer les valeurs</strong>. Le bouton <strong>Confirmer et créer les écritures</strong> reste désactivé tant que la période, le loyer brut, les honoraires ou le virement net manquent.</p>
            <p className="mt-2">Chaque facture créée est soldée par deux règlements : le <strong>virement net</strong> de l'agence, à rapprocher de votre relevé bancaire, et la part gardée par l'agence, enregistrée comme <strong>Encaissé par l'agence</strong>. Cette part est le loyer facturé moins le virement net (normalement ses honoraires TTC), ou tout le loyer si le virement est nul ou négatif. Si elle s'écarte des honoraires indiqués (loyer déjà TTC auquel la TVA du bail s'ajoute, autre retenue de l'agence), un avertissement <strong>Écart inhabituel</strong> l'annonce avant la confirmation : vérifiez le compte rendu, car cet écart serait enregistré comme encaissé par l'agence. Le compte du locataire et son relevé ne font apparaître aucune somme restant due, et le solde de tout compte ne propose pas de retenir cette part sur le dépôt de garantie. La part encaissée par l'agence n'est jamais proposée au rapprochement bancaire : aucune somme n'est arrivée sur votre compte.</p>
            <p className="mt-2"><strong>Quittance</strong> : pour un loyer encaissé par l'agence, c'est l'agence, mandataire du bailleur, qui délivre la quittance. L'application n'en émet pas, ni à la confirmation, ni par <strong>Générer la quittance</strong>, ni par le rattrapage des quittances manquantes ; la facture l'indique à la place du bouton.</p>
            <p className="mt-2"><strong>Écritures comptables</strong> : la confirmation passe, pour chaque facture, l'écriture de vente (411 locataire au débit, 706 et TVA collectée au crédit) et l'écriture d'encaissement par l'agence (compte 467 de l'agence au débit, 411 au crédit), qui passe aussi les honoraires en charge (622 au débit, 467 au crédit). La <strong>facture</strong> est datée du <strong>jour de la confirmation</strong> et reçoit le numéro suivant de votre numérotation en cours, sans trou ni doublon ; la période du compte rendu y figure comme <strong>date de l'opération</strong> (« Date de l'opération : période du 01/01/2025 au 31/01/2025 »). Les <strong>règlements</strong> (virement net et part gardée par l'agence) et les deux <strong>écritures</strong> sont datés du <strong>début de la période du compte rendu</strong> : le compte rendu de janvier 2025 confirmé le 18 décembre 2026 donne une facture du 18 décembre 2026, numérotée à la suite de vos factures de 2026, et des règlements et écritures au 1er janvier 2025. L'exercice comptable qui couvre le début de la période doit être ouvert : s'il n'existe pas ou s'il est clôturé, la confirmation est refusée, le message nomme l'exercice et la date, et rien n'est créé (aucun numéro de facture n'est utilisé). Au rapprochement du virement de l'agence, l'écriture de banque, datée du jour de l'opération bancaire, passe le virement au 512, au débit, contre le compte 467 au crédit, qui revient à zéro (même si les deux dates tombent dans des exercices différents). Les honoraires ne sont jamais passés par une écriture de banque : ils le sont une seule fois, avec la part gardée par l'agence. Si votre société est assujettie à la TVA, les honoraires sont passés hors taxe au 622 et leur TVA au compte 44566 de TVA déductible (le premier de votre plan, sinon 445660, créé) ; en franchise de TVA, les honoraires sont passés TTC au 622. Pour une facture hors compte rendu, l'écriture de banque passe le virement contre le même compte locataire que la facture (le premier compte 411 de votre plan, sinon 411000 ; si votre plan a un compte 411 par locataire, tous les règlements vont sur le premier). Si le loyer facturé diffère d'un centime du virement net plus les honoraires (arrondi), ce centime est porté sur le net attendu : les honoraires et leur TVA restent ceux du relevé de l'agence (par exemple 1 000,00 €, virement 855,99 €, honoraires 144,00 € : net attendu 856,00 €). Le virement réel de 855,99 € se rapproche quand même, avec une tolérance limitée à un centime, réservée aux règlements d'un compte rendu d'agence et seulement si aucun règlement n'a le montant exact et qu'un seul correspond ; l'écriture de banque solde le compte 467 et passe ce centime en écart d'arrondi (compte 658 s'il manque, 758 s'il est en trop), et le compte du locataire ne l'affiche pas comme trop-perçu. Les autres règlements se rapprochent au centime exact. Le compte 467 utilisé est le premier compte de votre plan qui commence par 4671 ; s'il n'en existe aucun, le compte 467100 « Agence de gestion (mandataire) » est créé. Pour suivre plusieurs agences séparément, créez-vous un compte 4671 par agence : l'application prend le premier dans l'ordre des numéros.</p>
            <p className="mt-2">Si le virement net est nul, la facture du locataire est créée et marquée payée, entièrement encaissée par l'agence, sans virement pour vous ; s'il est négatif (honoraires ou travaux supérieurs au loyer encaissé), saisissez-le avec le signe moins (« -50,00 ») : l'écran affiche la somme due à l'agence. Comme toujours, les honoraires sont passés en charge (622, et TVA déductible si votre société y est assujettie) dès la confirmation, et le compte 467 garde la somme due à l'agence ou à recevoir d'elle. Le compte rendu apparaît « Rapproché sans virement ».</p>
            <p className="mt-2">La confirmation crée une facture réglée et le règlement du virement net, une seule fois : si deux personnes confirment le même compte rendu en même temps, la seconde reçoit « Ce compte rendu est déjà rapproché ». La facture est adressée au locataire et au lot <strong>de la période du compte rendu</strong>, même si le bail a changé de titulaire ou de lot depuis ; si la période couvre plusieurs titulaires (par exemple M. A jusqu'au 15 janvier, Mme B à partir du 16), l'écran annonce avant confirmation une facture par période de titularité, au prorata des jours (15/31 et 16/31) : loyer, honoraires, virement et règlements sont répartis ainsi, au centime près. Un titulaire qui revient (M. A du 1er au 10, Mme B du 11 au 20, M. A du 21 au 31) reçoit une facture pour chacune de ses périodes, soit trois factures. Les factures créées sont réglées et ne peuvent plus être modifiées : si l'agence a réparti autrement, vérifiez avec elle avant de confirmer ; après confirmation, une facture ne se corrige que par un avoir qui l'annule entièrement. Un compte rendu rapproché ne peut plus être supprimé, même si la suppression a été demandée juste avant la confirmation.</p>
            <p className="mt-2">Un compte rendu resté <strong>En attente</strong> se reprend depuis l'historique : <strong>Compléter / confirmer</strong> rouvre la saisie et la confirmation, <strong>Supprimer</strong> le retire après confirmation. Les montants se saisissent au format français (« 1 056,00 ») ; une saisie illisible est signalée et rien n'est enregistré. « Non lu » ne concerne que les comptes rendus en attente : un compte rendu rapproché affiche les valeurs confirmées.</p>
            <p className="mt-2">Au rapprochement bancaire automatique, si l'agence vous a versé en un seul virement la somme des factures d'un même compte rendu (plusieurs titulaires sur la période), ces règlements sont rapprochés ensemble de ce virement, en une seule écriture de banque. Si deux comptes rendus pourraient correspondre au même virement, si le virement correspond aussi à un règlement seul du même montant, ou si un virement couvre plusieurs baux ou plusieurs comptes rendus, rien n'est rapproché d'office : sur la page <strong>Rapprochement</strong>, sélectionnez le virement, cochez dans l'onglet <strong>Règlements</strong> les règlements qu'il couvre, puis cliquez sur <strong>Rapprocher les N règlements cochés</strong> ; le bouton n'est actif que si le total coché est égal au montant du virement. Annuler l'un des rapprochements d'un tel groupe les annule tous, et le virement redevient à rapprocher en entier.</p>
            <p className="mt-2">Les factures en gestion de tiers émises par la facturation suivent la même règle : dès qu'elles sont soldées par le net de l'agence (relevé de gestion rapproché, rapprochement automatique, ventilation d'un virement, rapprochement d'une facture, ou règlement du net saisi à la main sur la facture), la part gardée par l'agence est enregistrée comme encaissée par elle, et une écriture passe en même temps cette part en honoraires (622, et TVA déductible le cas échéant) contre le compte du locataire. Les virements de l'agence ne passent que le montant reçu (512 contre le compte du locataire) : les honoraires n'apparaissent en charge qu'une fois la facture soldée, et ne sont jamais comptés deux fois, même si plusieurs virements partiels sont rapprochés avec la même facture. Par exemple, pour un loyer de 1 200 € (virement net attendu 1 056 €, honoraires 144 €) réglé par deux virements de 500 € et 556 €, rien n'est passé en honoraires après le premier ; au second, la facture est soldée et l'écriture d'honoraires est passée. Attention : une écriture d'honoraires que vous auriez passée vous-même en opérations diverses n'est pas reconnue ; dans ce cas, vérifiez le compte 622 et supprimez le doublon. Si vous annulez ensuite le rapprochement d'un virement, dans n'importe quel ordre, et que la facture n'est plus soldée, la part de l'agence et son écriture d'honoraires sont retirées ensemble, et le compte du locataire montre de nouveau le reste dû ; si cette écriture a été validée ou lettrée, l'annulation est refusée : dévalidez-la ou retirez le lettrage d'abord. Pour une facture rapprochée avant cette règle, dont l'écriture de banque d'un virement porte encore les honoraires, l'annulation d'un autre virement de la même facture est refusée, avec un message qui indique la date du virement à annuler d'abord. Si un avoir a été émis, le net attendu est réduit d'autant.</p>
            <p className="mt-2">Dans les rapports <strong>Compte rendu de gestion</strong> et <strong>Suivi mensuel</strong>, les loyers encaissés se lisent en deux parts : <strong>Viré au propriétaire</strong> et <strong>Encaissé par l'agence</strong>. Le résultat net part du viré au propriétaire, moins les charges : les honoraires gardés par l'agence ne le gonflent pas. Si un virement net était négatif, la somme due à l'agence apparaît sur une ligne <strong>Dû à l'agence</strong> et est déduite du résultat net.</p>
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
