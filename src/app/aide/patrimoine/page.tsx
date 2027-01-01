import { Building2 } from "lucide-react";
import { HelpPageLayout, HelpSection, HelpStep, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Gestion du patrimoine | Centre d'aide",
  alternates: { canonical: "/aide/patrimoine" },
};

export default function PatrimoinePage() {
  return (
    <HelpPageLayout
      slug="patrimoine"
      icon={<Building2 className="h-6 w-6" />}
      title="Gestion du patrimoine"
      description="Gérez vos immeubles, lots, diagnostics, maintenances et états des lieux depuis un espace centralisé."
    >
      <HelpSection id="vue-ensemble" title="Vue d'ensemble du patrimoine">
        <p>
          La page <strong>Patrimoine</strong> affiche la liste de tous vos immeubles avec des indicateurs clés : nombre de lots, taux d'occupation, revenus annuels et valeur estimée du patrimoine.
        </p>
        <p>
          Chaque immeuble est présenté sous forme de carte avec un badge de type (habitation, bureau, commerce, mixte), le nombre de lots occupés sur le total, le revenu locatif annuel et le rendement brut (en vert si &ge; 5%, orange si 3-5%, rouge si &lt; 3%).
        </p>
        <p>
          Au-dessus de la liste, recherchez un immeuble par nom, adresse, ville ou code postal, filtrez par type et par ville, triez par nom, ville ou date d'ajout et passez d'une page à l'autre. Les indicateurs portent sur tous les immeubles correspondant aux critères. La page <strong>Lots</strong> fonctionne de même : recherche par numéro, étage, immeuble ou adresse, filtres statut, type et immeuble, tri par immeuble, numéro, surface ou statut, et décompte par statut. L'adresse de la page reprend vos critères : partageable, et le bouton retour restaure la vue.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous avez 3 immeubles. La carte de la &laquo; Résidence les Acacias &raquo; affiche : 8 lots (6 occupés / 2 vacants), 75% d'occupation, 58 200 &euro;/an de revenus, rendement brut 5.8% (badge vert). Un badge orange alerte : &laquo; 1 bail expire dans 60 jours &raquo;.
          </p>
        </div>
        <InfoBox type="tip">
          Le taux d'occupation et les revenus annuels sont calculés au jour de la consultation : un bail signé qui n'a pas encore commencé ne rend pas le lot occupé et son loyer ne compte qu'à partir de sa date de début. Sur la fiche de l'immeuble, le lot affiche alors « Bail à venir » et la date de début du bail. Un indicateur d'alerte s'affiche si un bail expire dans les 90 prochains jours sur l'un de vos immeubles. Les rendements sont colorés : vert &ge; 5%, orange 3-5%, rouge &lt; 3%.
        </InfoBox>
        <InfoBox type="info">
          À la création d'un immeuble, l'<strong>import intelligent</strong> lit l'acte d'acquisition (PDF) et préremplit le formulaire : nom, adresse, type, année de construction, surface, date et prix d'acquisition (repris aussi comme valeur comptable nette). Le prix alimente aussitôt le coût d'acquisition et la valeur vénale. Une valeur que l'IA n'a pas pu lire clairement (année hors bornes, montant illisible, date impossible) est laissée vide : complétez-la avant d'enregistrer. Un récapitulatif vous est présenté avant la création.
        </InfoBox>
      </HelpSection>

      <HelpSection id="fiche-immeuble" title="Fiche immeuble détaillée">
        <p>
          En cliquant sur un immeuble, vous accédez à sa fiche complète organisée en plusieurs sections :
        </p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Informations générales</p>
            <p>Nom, adresse complète, type de bien, année de construction, surface totale, nombre de lots. Vous pouvez modifier ces informations via le bouton Modifier en haut de page.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Valorisation</p>
            <p>Valeur de marché, valeur nette comptable. Le bouton <strong>Évaluation IA</strong> lance une estimation automatique basée sur les données du marché immobilier.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Liste des lots</p>
            <p>Tableau de tous les lots avec numéro, type, étage, surface, statut (vacant, occupé, en travaux) et loyer actuel. Ajoutez un lot directement depuis cette section.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Diagnostics</p>
            <p>Liste de tous les diagnostics obligatoires (DPE, amiante, plomb, gaz, électricité, etc.) avec la date de réalisation, le résultat et la date d'expiration. Un code couleur indique les diagnostics expirés (rouge) ou expirant bientôt (orange).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Interventions techniques</p>
            <p>Historique des maintenances et interventions avec titre, date planifiée, coût et statut d'avancement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Documents</p>
            <p>Tous les documents rattachés à l'immeuble, classés par catégorie avec alerte d'expiration pour les documents à durée limitée.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="lots" title="Gestion des lots">
        <p>
          Un lot représente une unité locative au sein d'un immeuble : appartement, local commercial, parking, cave, etc.
        </p>
        <HelpStep number={1} title="Créer un lot">
          <p>Depuis la fiche immeuble, cliquez sur <strong>Ajouter un lot</strong>. Renseignez le numéro/identifiant, le type de lot, l'étage, la surface en m² et le loyer de référence.</p>
        </HelpStep>
        <HelpStep number={2} title="Types de lots disponibles">
          <p>Habitation, meublé, commercial, bureau, parking, cave, entrepôt, terrain, mixte et autre. Le type influence les options de bail disponibles.</p>
        </HelpStep>
        <HelpStep number={3} title="Statuts d'un lot">
          <p>Un lot peut être <strong>Vacant</strong> (disponible à la location), <strong>Occupé</strong> (bail actif), <strong>En travaux</strong> (indisponible temporairement) ou <strong>Réservé</strong> (bail en préparation).</p>
        </HelpStep>
        <div className="rounded-lg border p-4 bg-muted/20">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Vous créez le lot &laquo; Apt 3B &raquo; (type Habitation, 2e étage, 65 m², loyer de référence 850 &euro;/mois). Son statut initial est &laquo; Vacant &raquo;. Quand vous créez un bail pour ce lot, il passe automatiquement à &laquo; Occupé &raquo;. Si le locataire part et que vous prévoyez des travaux de rafraîchissement, passez-le manuellement en &laquo; En travaux &raquo;.
          </p>
        </div>
        <InfoBox type="info">
          Un lot ne peut avoir qu'un seul bail actif à la fois. Pour changer de locataire, il faut d'abord résilier le bail en cours, puis en créer un nouveau. L'historique de tous les baux passés reste consultable.
        </InfoBox>
      </HelpSection>

      <HelpSection id="regime-propriete" title="Régime de propriété d'un lot et ventilation des loyers">
        <p>
          Le bloc <strong>Régime de propriété</strong> de la fiche d&apos;un lot indique à qui reviennent les loyers : un ou plusieurs pleins propriétaires (indivision, avec la quote-part de chacun), ou un usufruitier et un nu-propriétaire après un démembrement. La carte <strong>Loyers — Ventilation par bénéficiaire</strong> en déduit, pour l&apos;année, le quittancé, l&apos;encaissé et le restant dû de chacun.
        </p>
        <HelpStep number={1} title="Des droits complets à 100 %">
          <p>Vous pouvez saisir les quotes-parts une à une. Tant que les parts d&apos;un même droit (pleine propriété, ou usufruit et nue-propriété) ne totalisent pas 100 %, la ventilation est suspendue : un avertissement s&apos;affiche, par exemple &laquo; Droits incomplets : 40 % renseignés &raquo;, et les montants apparaissent sur la ligne &laquo; Non ventilé &raquo;. Aucun loyer n&apos;est attribué en entier aux seuls propriétaires déjà renseignés.</p>
        </HelpStep>
        <HelpStep number={2} title="Répartition au centime">
          <p>Les montants sont répartis au centime près : la somme des parts est toujours égale au total. Trois indivisaires à un tiers chacun reçoivent 4 000 &euro; chacun sur 12 000 &euro; de loyers.</p>
        </HelpStep>
        <HelpStep number={3} title="Restant dû au 31 décembre">
          <p>La colonne &laquo; Restant dû &raquo; donne ce qui restait à percevoir au 31 décembre de l&apos;année affichée : seuls les règlements et avoirs datés jusqu&apos;à ce jour (heure de Paris) sont déduits. Un loyer de décembre 2026 réglé le 5 janvier 2027 figure donc pour 1 000 &euro; dans le restant dû de 2026, même si la facture est aujourd&apos;hui payée.</p>
        </HelpStep>
        <HelpStep number={4} title="Fin d'un usufruit temporaire">
          <p>À l&apos;échéance d&apos;un usufruit à durée déterminée, la pleine propriété est réunie au nu-propriétaire (article 617 du Code civil) : les loyers postérieurs lui reviennent, comme plein propriétaire. Un message le rappelle sur la fiche du lot.</p>
        </HelpStep>
        <InfoBox type="warning">
          Une nue-propriété saisie sans usufruit, ou des parts qui ne totalisent pas 100 %, suspendent la ventilation et la synthèse fiscale du lot jusqu&apos;à ce que le régime soit complété.
        </InfoBox>
      </HelpSection>

      <HelpSection id="diagnostics" title="Diagnostics obligatoires">
        <p>
          {APP_NAME} vous aide à suivre les diagnostics obligatoires de vos immeubles et à anticiper les renouvellements.
        </p>
        <p>
          Les types de diagnostics gérés : DPE (Diagnostic de Performance Énergétique), amiante, plomb, gaz, électricité, termites, ERP (État des Risques et Pollutions), loi Carrez, assainissement et autres.
        </p>
        <p>
          Pour chaque diagnostic, vous renseignez la date de réalisation, la date d'expiration, le résultat et vous pouvez joindre le fichier PDF du rapport. L'application calcule automatiquement le statut :
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong className="text-success">Valide</strong> : le diagnostic est en cours de validité</li>
          <li><strong className="text-warning">Expire bientôt</strong> : expiration dans les 90 prochains jours</li>
          <li><strong className="text-danger">Expiré</strong> : le diagnostic doit être renouvelé</li>
        </ul>
        <InfoBox type="warning">
          Des diagnostics expirés peuvent entraîner des sanctions légales. L'application vous alerte automatiquement avant l'expiration.
        </InfoBox>
      </HelpSection>

      <HelpSection id="maintenances" title="Maintenances et interventions">
        <p>
          Suivez toutes les interventions techniques sur vos immeubles : plomberie, électricité, toiture, ravalement, etc. Chaque intervention comporte un titre, une description, une date planifiée, un coût estimé et un statut d'avancement.
        </p>
        <HelpStep number={1} title="Rattacher un prestataire">
          <p>Sur la fiche immeuble, choisissez <strong>Ajouter</strong> dans les interventions récentes.
            Sélectionnez le lot ou tout l’immeuble. Si vous avez accès aux contacts, vous pouvez choisir un prestataire actif de la société.
            Il ne reçoit aucun message.</p>
        </HelpStep>
        <HelpStep number={2} title="Repérer les retards">
          <p>Ouvrez <strong>Échéancier et suivi</strong>. Une date prévue dépassée sans réalisation signale un retard.
            Les interventions sans date figurent dans « À planifier ». Les dates sont lues en heure de Paris.</p>
          <p>Dépliez un prestataire pour voir son historique sur cet immeuble. Le délai mesure les jours entre la saisie
            et la réalisation. Le retard compare la réalisation à la date prévue. Une avance vaut zéro jour de retard.</p>
        </HelpStep>
        <HelpStep number={3} title="Contrôler les coûts et les passages">
          <p>Dans Échéancier et suivi, ouvrez <strong>Coûts et points à vérifier</strong>. Choisissez une année et un lot.
            Une réalisation datée remplace la prévision pour le classement annuel. « Tout l’immeuble » regroupe les interventions
            sans lot. La sélection initiale couvre aussi les lots. Les totaux incluent toutes les lignes sélectionnées, y compris les estimations.</p>
          <p>Les montants manquants sont signalés et exclus. Une dépense non marquée payée reste à vérifier.
            Le contrôle des passages repère un même prestataire prévu plusieurs fois le même jour dans cet immeuble,
            même sur des lots différents. Vérifiez les horaires avec le planning avant toute décision.</p>
        </HelpStep>
        <HelpStep number={4} title="Préparer les contrôles">
          <p>Dans le calendrier préventif, choisissez une fréquence sur la dernière réalisation de chaque entretien.
            Comparez les dates proposées aux expirations enregistrées des diagnostics. Les fréquences disparaissent au rechargement.
            Elles ne créent ni rendez-vous ni relance.</p>
          <p>Pour comparer des sinistres fictifs, ouvrez le simulateur dans Tickets. Nommez chaque dossier et ajoutez
            le calcul au tableau. Reprenez un dossier et remplacez son calcul après modification. Un montant attendu ne réduit pas
            le reste à charge. Le rechargement efface les simulations.</p>
        </HelpStep>
        <HelpStep number={5} title="Repérer les retours rapprochés">
          <p>Dans Échéancier et suivi, ouvrez <strong>Interventions répétées et remplacement</strong>.
            Choisissez la période et le délai maximal entre deux jours de passage. Vérifiez le matériel concerné,
            car le rapprochement repose sur le lot et le titre. Les entretiens périodiques figurent aussi dans la liste.</p>
          <p>Comparez ensuite un devis de remplacement au coût de plusieurs réparations futures sur douze mois.
            Les coûts passés restent dans l’historique. La simulation temporaire ne passe aucune commande.</p>
        </HelpStep>
        <HelpStep number={6} title="Suivre les indemnités attendues">
          <p>Dans Tickets, indiquez le solde promis et, si elle est connue, la date annoncée du versement.
            Ajoutez le calcul au tableau. Choisissez la date de suivi fictive pour repérer les promesses à vérifier.
            Seules les sommes saisies comme reçues diminuent le reste à charge.</p>
        </HelpStep>
      </HelpSection>

      <HelpSection id="etats-lieux" title="États des lieux">
        <p>
          Les états des lieux d'entrée et de sortie sont accessibles depuis la fiche bail. Ils documentent l'état de chaque pièce et équipement du lot lors de l'entrée et du départ du locataire.
        </p>
        <p>
          Pour chaque état des lieux, vous renseignez la date, la personne ayant réalisé la visite, et les observations pièce par pièce. Vous pouvez joindre des photos et le document PDF signé.
        </p>
        <p>
          Un modèle de pièces adapté au type de bail est proposé. Tant que rien n&apos;est saisi, <strong>Appliquer le modèle</strong> remplace les pièces affichées. Une fois la saisie commencée (observation, état modifié, pièce ajoutée), deux choix s&apos;offrent à vous : <strong>Ajouter les pièces manquantes du modèle</strong>, qui conserve votre saisie, ou <strong>Remplacer par le modèle</strong>, qui demande une confirmation car la saisie est alors perdue.
        </p>
        <p>
          La fiche d&apos;un état des lieux indique le locataire et le lot du jour de sa réalisation : une cession du bail ou un changement de lot principal intervenus ensuite ne la modifient pas.
        </p>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur le patrimoine">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment modifier les informations d'un immeuble ?</p>
            <p>Rendez-vous sur la fiche de l'immeuble concerné, puis cliquez sur le bouton <strong>Modifier</strong> en haut de page. Vous pourrez mettre à jour le nom, l'adresse, le type de bien, l'année de construction et la surface totale.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Puis-je supprimer un immeuble ?</p>
            <p>Uniquement si aucun lot de cet immeuble n'a de bail actif. Si c'est le cas, la suppression est possible depuis la fiche immeuble. Dans le cas contraire, vous devrez d'abord résilier tous les baux en cours.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment changer le statut d'un lot (vacant, occupé, en travaux) ?</p>
            <p>Le statut d'un lot est mis à jour automatiquement en fonction des baux : il passe à « Occupé » lorsqu'un bail est actif et à « Vacant » lorsque le bail est résilié. Vous pouvez également forcer manuellement le statut depuis la fiche lot (par exemple pour le passer en « En travaux »).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Un lot peut-il avoir plusieurs baux en même temps ?</p>
            <p>Non, un seul bail actif est autorisé par lot. Pour changer de locataire, vous devez d'abord résilier le bail en cours, puis en créer un nouveau.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter un diagnostic DPE ?</p>
            <p>Depuis la fiche immeuble, rendez-vous dans la section <strong>Diagnostics</strong>, puis cliquez sur <strong>Ajouter un diagnostic</strong>. Choisissez le type (DPE), renseignez la date de réalisation, le résultat et joignez le fichier PDF du rapport.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quand suis-je alerté pour un diagnostic expirant ?</p>
            <p>L'application vous alerte 90 jours avant l'expiration d'un diagnostic avec un badge orange « Expire bientôt ». Une fois le diagnostic expiré, un badge rouge « Expiré » s'affiche pour vous inciter à le renouveler rapidement. En plus, chaque membre de la société reçoit une notification 30 jours avant l'expiration, une par diagnostic : deux diagnostics du même immeuble qui expirent le même mois donnent deux notifications. Un membre ajouté à la société pendant ces 30 jours reçoit lui aussi l'alerte au passage suivant.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment planifier une maintenance ?</p>
            <p>Depuis la fiche immeuble, allez dans la section <strong>Interventions</strong> et cliquez sur <strong>Nouvelle intervention</strong>. Renseignez le titre, la description, la date planifiée et le coût estimé. Vous pourrez ensuite suivre l'avancement et ajouter le coût réel.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment importer plusieurs lots en même temps ?</p>
            <p>Rendez-vous dans <strong>Import données &gt; Import CSV / Excel</strong> et déposez un fichier contenant les colonnes suivantes : numéro lot, type lot, surface, étage et nom d'immeuble. L'application vérifie les données et crée les lots automatiquement.</p>
            <p className="mt-2">Le fichier est lu tel quel, en texte : les zéros en tête sont conservés (code postal « 01000 », lot « 007 », SIRET, téléphone). Deux colonnes portant le même intitulé (par exemple deux colonnes « Surface ») font refuser le fichier avec un message qui les désigne : renommez-en une. Un numéro de lot est unique dans son immeuble sans tenir compte des majuscules ni des espaces : « a1 », « A1 » et « A 1 » désignent le même lot, que vous le créiez à la main, par import ou en modifiant un lot.</p>
            <p className="mt-2">Les erreurs indiquent le numéro de la ligne dans votre fichier, lignes vides comprises (en-tête = ligne 1). Le format est reconnu au contenu du fichier, quelle que soit la casse de son extension (« .XLSX » ou « .xlsx ») ; l'ancien format Excel 97-2003 (.xls) n'est pas pris en charge : enregistrez le fichier au format .xlsx ou CSV.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment voir tous les lots vacants ?</p>
            <p>Sur la page <strong>Patrimoine</strong>, le taux d'occupation est affiché pour chaque immeuble. Pour voir le détail, ouvrez la fiche d'un immeuble et filtrez les lots par statut « Vacant » dans le tableau des lots.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Qu'est-ce que l'évaluation IA d'un immeuble ?</p>
            <p>Il s'agit d'une estimation automatique de la valeur de votre immeuble, basée sur l'adresse, la surface, le type de bien, le taux d'occupation et les données de marché (transactions récentes DVF). L&apos;occupation, les loyers et les charges transmis sont ceux du jour de l&apos;évaluation : un bail qui n&apos;a pas encore commencé est signalé à part (engagement futur), sans compter dans l&apos;occupation ni dans les loyers, et une charge datée après ce jour n&apos;est pas retenue. Accessible depuis la fiche immeuble via le bouton <strong>Évaluation IA</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment ajouter des photos à un état des lieux ?</p>
            <p>Depuis la fiche bail, rendez-vous dans la section <strong>États des lieux</strong>. Lors de la création ou de la modification d'un état des lieux, vous pouvez joindre des photos pour chaque pièce inspectée afin de documenter l'état du logement.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
