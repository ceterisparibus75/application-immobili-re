import { BarChart3 } from "lucide-react";
import { HelpPageLayout, HelpSection, InfoBox } from "../_components/help-page-layout";

export const metadata = {
  title: "Tableau de bord et rapports | Centre d'aide",
  alternates: { canonical: "/aide/dashboard" },
};

export default function DashboardPage() {
  return (
    <HelpPageLayout
      slug="dashboard"
      icon={<BarChart3 className="h-6 w-6" />}
      title="Tableau de bord et rapports"
      description="Visualisez vos indicateurs clés en temps réel, analysez les tendances et générez des rapports détaillés."
    >
      <HelpSection id="a-traiter" title="Ouvrir les éléments à traiter">
        <p>Dans le menu ou sur le tableau de bord, ouvrez <strong>À traiter</strong> pour consulter les tâches de la société active. Le compteur indique votre total sur toutes les pages. Chaque page contient jusqu’à 50 tâches, classées par urgence puis par échéance.</p>
        <p>Pour agir vous-même, choisissez le bouton de la ligne, par exemple <strong>Relancer ou encaisser</strong> ou <strong>Rapprocher</strong>. Vérifiez les informations dans le panneau avant de confirmer. Pour déléguer, choisissez <strong>Assigner</strong> puis un collègue autorisé à réaliser cette opération.</p>
        <p>Pour retrouver vos missions, ouvrez la cloche puis <strong>Mes tâches assignées</strong>, ou sélectionnez ce filtre dans <strong>À traiter</strong>. Le signal indique vos tâches ouvertes dans la société active. Il se met à jour au retour sur la fenêtre et chaque minute dans un onglet visible. Aucun courriel ne part lors de l’assignation. Si un collègue manque dans la liste, vérifiez son accès au tableau de bord et ses droits sur le module concerné.</p>
        <p>Dans <strong>Mes tâches assignées</strong>, la liste se met à jour au retour sur l’onglet et lorsque la cloche détecte un changement du nombre de tâches. Si une tâche en remplace une autre, le total peut rester identique. Terminez votre saisie ou fermez les options ouvertes, puis choisissez <strong>Actualiser la liste</strong>. Vérifiez la société active et l’heure de lecture avant de décider.</p>
        <p>Dans <strong>Location et patrimoine</strong>, choisissez <strong>Examiner la révision</strong> pour comparer les loyers. Valider seul ne déclenche aucun envoi. Pour un bail à échéance, ouvrez <strong>Gérer le bail</strong>. Si le renouvellement est convenu à loyer inchangé, saisissez la nouvelle date et vérifiez les deux dates avant de confirmer. Vous pouvez aussi enregistrer un congé ou préparer la sortie.</p>
        <p>Dans <strong>Banque</strong>, ouvrez <strong>Rapprocher</strong>. Pour ventiler un reliquat, vérifiez le locataire et cochez les factures. Le montant proposé est limité au disponible. Le surplus reste ouvert par défaut. Pour le créditer, vérifiez le montant et le bénéficiaire avant de confirmer la clôture. Pour un prêt, le débit doit correspondre à une échéance ou à une composante encore due.</p>
        <p>La liste regroupe les factures échues avec un reste à payer, les révisions proposées, les baux et diagnostics qui arrivent à échéance d’ici 90 jours, les tickets ouverts ou en attente et les candidatures actives. Une révision ouvre la proposition à examiner. Une candidature ouvre le dossier concerné.</p>
        <p>Choisissez un volet pour filtrer les tâches. Le compteur en haut de page conserve le total de la société. Dans <strong>Banque</strong>, ouvrez une opération pour rapprocher le montant restant. Dans <strong>Charges</strong>, vérifiez le solde provisoire avant de finaliser le décompte.</p>
        <p>Dans <strong>Imports</strong>, reprenez uniquement les lignes rejetées puis marquez le lot traité. La liste reprend les erreurs dont le nombre a été enregistré. Elle ne conserve pas le fichier à réimporter.</p>
        <p>Les administrateurs autorisés voient les demandes <strong>RGPD</strong> à examiner ou à reprendre. Ouvrez la demande pour consulter son détail.</p>
        <p>Le volet <strong>Facturation</strong> affiche le total TTC des brouillons à valider et des pièces à envoyer. Si la livraison échoue, vérifiez la preuve et le destinataire avant de renvoyer la pièce. La relance apparaît ensuite si la facture reste échue et impayée.</p>
        <p>Pour une refacturation déjà envoyée sans bail, ouvrez <strong>Relancer ou encaisser</strong>. Vérifiez le montant et l’adresse de facturation du locataire, ou son adresse principale si aucune adresse de facturation n’est renseignée. Choisissez <strong>Envoyer le rappel de facture</strong> pour envoyer un rappel amiable sans créer de bail.</p>
        <p>Pour une relance, le montant affiché est le reste sur cette facture. Vérifiez le solde du locataire avant de le relancer. Un crédit à affecter peut déjà couvrir cette somme.</p>
        <p>Dans la vue multi-sociétés du propriétaire, le titre propose de choisir la société si nécessaire. Les factures échues dont le compte est soldé ou créditeur apparaissent dans « Factures à rapprocher ».</p>
      </HelpSection>

      <HelpSection id="kpi" title="Indicateurs clés (KPI)">
        <p>
          Le tableau de bord affiche 4 indicateurs principaux en haut de page, recalculés à chaque chargement avec les données les plus récentes :
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Revenus du mois</p>
            <p>Montant total des loyers perçus sur le mois en cours, avec la variation en pourcentage par rapport au mois précédent (flèche verte en hausse, rouge en baisse).</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Taux d'occupation</p>
            <p>Pourcentage de lots occupés sur le total de lots, avec une barre de progression visuelle. Indicateur clé de la performance locative.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Impayés</p>
            <p>Montant total des factures en retard de paiement. Affiché en rouge si supérieur à 0, avec le nombre de factures concernées. Les dépôts de garantie n'y figurent pas : un dépôt non versé à l'échéance apparaît à part, sur la ligne <strong>Dépôts de garantie non versés</strong> du bloc Facturation (nombre et montant restant dû), qui ouvre la liste des factures de dépôt de garantie.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Trésorerie / Rendement</p>
            <p>Selon le contexte : solde de trésorerie disponible ou rendement brut annualisé. Le rendement brut rapporte les revenus facturés des 12 derniers mois à la valeur des immeubles. Si un immeuble n&apos;a aucune valeur (ni évaluation, ni valeur de marché, ni prix d&apos;achat), le calcul ne porte que sur les immeubles valorisés, revenus compris, et la carte l&apos;indique : « sur 1 immeuble sur 2 ». Sans aucun immeuble valorisé, la carte affiche la trésorerie. Une alerte apparaît si des baux expirent prochainement.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="endettement" title="Synthèse de l'endettement">
        <p>
          Si vous avez des emprunts en cours, une carte <strong>Endettement</strong> apparaît sous les indicateurs clés. Elle affiche le capital restant dû, la mensualité totale et le ratio LTV (Loan-to-Value).
        </p>
        <p>
          Un tableau récapitulatif par prêteur montre : le nom de la banque, le nombre de prêts, le capital restant dû, la mensualité et une barre de progression du remboursement.
        </p>
      </HelpSection>

      <HelpSection id="graphiques" title="Graphiques interactifs">
        <p>
          Le tableau de bord propose 6 graphiques interactifs qui se mettent à jour automatiquement :
        </p>
        <div className="space-y-4">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Revenus mensuels</p>
            <p>Courbe d'évolution des revenus sur les 12 derniers mois. Permet d'identifier les tendances et les saisonnalités.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Occupation par immeuble</p>
            <p>Graphique en barres montrant le nombre de lots occupés vs vacants par immeuble. Identifiez rapidement les biens sous-performants.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Impayés par ancienneté</p>
            <p>Répartition des impayés par tranche d'âge : 0-30 jours, 30-60 jours, plus de 60 jours. Plus l'impayé est ancien, plus il est difficile à recouvrer.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Évolution du patrimoine</p>
            <p>Courbe montrant l'évolution de la valeur totale de votre patrimoine immobilier dans le temps.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Concentration des risques</p>
            <p>Diagramme montrant le poids de chaque locataire dans vos revenus. Un locataire représentant plus de 30% des revenus constitue un risque de concentration.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Timeline des baux</p>
            <p>Vue chronologique des échéances de baux. Les baux expirant dans les 3 mois sont signalés en rouge, dans les 6 mois en orange.</p>
          </div>
        </div>
      </HelpSection>

      <HelpSection id="monitoring" title="Panneau de monitoring détaillé">
        <p>
          À droite du tableau de bord, un panneau de suivi regroupe des indicateurs détaillés par catégorie :
        </p>
        <div className="space-y-3">
          {[
            { title: "Patrimoine", items: "Nombre d'immeubles, de lots, taux d'occupation, valeur estimée, rendement brut" },
            { title: "Locataires et baux", items: "Locataires actifs, baux en cours, baux expirant bientôt" },
            { title: "Facturation", items: "Loyer mensuel HT, factures impayées, montant des impayés, dépôts de garantie non versés, charges récupérables" },
            { title: "Trésorerie", items: "Solde disponible sur tous les comptes (vert si positif, rouge si négatif)" },
            { title: "Technique", items: "Diagnostics expirant, maintenances ouvertes" },
            { title: "Endettement", items: "Capital restant dû, mensualité totale, nombre de prêts, ratio LTV" },
          ].map((cat) => (
            <div key={cat.title} className="rounded-lg border p-3">
              <p className="text-sm font-semibold text-foreground">{cat.title}</p>
              <p className="text-xs text-muted-foreground">{cat.items}</p>
            </div>
          ))}
        </div>
      </HelpSection>

      <HelpSection id="taches" title="Traiter ou assigner une tâche">
        <p>Avec les droits de modification du module concerné, choisissez <strong>Traité</strong> ou <strong>Ignorer</strong> avec un motif. Ce choix ne vaut que pour vous. Il ne modifie ni la fiche source, ni le suivi de vos collègues. Pour revenir sur votre décision, ouvrez <strong>Voir mes traités/ignorés</strong> puis choisissez <strong>Rouvrir</strong>.</p>
        <p>Vous pouvez assigner une tâche à un membre ou au propriétaire ayant un compte actif, accès au tableau de bord et les droits nécessaires pour réaliser la tâche. La consultation seule ne suffit pas. La tâche revient dans la liste ouverte du destinataire même s’il l’avait déjà traitée ou ignorée. Les autres membres la voient toujours. Aucun message automatique n’est envoyé.</p>
        <p>Si un collègue a changé l’affectation entre-temps, rechargez la page pour voir le responsable actuel avant de réessayer.</p>
      </HelpSection>

      <HelpSection id="digest-quotidien" title="Digest quotidien par email">
        <p>
          Chaque matin, le <strong>digest quotidien</strong> (activable dans <strong>Paramètres</strong>) résume ce qui est à traiter sur vos sociétés : brouillons à valider, impayés échus, révisions, baux qui arrivent à échéance, documents à renouveler et emails non livrés. Rien à signaler, pas d'email. Il peut être remplacé par un résumé hebdomadaire, envoyé le lundi, dans les préférences de notification.
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li><strong>Un seul digest par jour</strong> : même si l'envoi est relancé, vous ne recevez pas deux fois le digest du même jour. Si l'envoi échoue, il pourra être repris le jour même.</li>
          <li><strong>Baux qui arrivent à échéance</strong> : comptés d'après le terme de la période en cours, après reconduction tacite — la même échéance que les alertes des baux. Un meublé arrivé à son terme le 31/12/2025 et reconduit jusqu'au 31/12/2026 est signalé dans les 30 jours qui précèdent le 31/12/2026. Un bail dont la sortie du locataire est programmée avant ce terme n&apos;est pas compté : il se termine par la sortie.</li>
          <li><strong>Emails non livrés</strong> : rejets et échecs d'envoi survenus depuis le digest précédent (24 heures), d'après la date du rejet et non celle de l'envoi : un rejet arrivé aujourd'hui pour un email envoyé il y a deux jours est signalé. Le lien ouvre les preuves d'envoi filtrées sur ces mêmes statuts (rejetés ou en échec).</li>
        </ul>
      </HelpSection>

      <HelpSection id="notifications" title="Notifications (cloche)">
        <p>
          La cloche de l&apos;en-tête et la page <strong>Notifications</strong> affichent la même liste, mise à jour en temps réel. Les plus récentes sont toujours en tête.
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li>Pour ouvrir le dossier associé, cliquez où vous voulez sur la notification, même si elle est déjà lue. Sur la page Notifications, la coche permet de la marquer comme lue sans ouvrir le dossier.</li>
          <li><strong>Filtre « Urgent »</strong> : les 20 alertes urgentes non lues les plus récentes (rejets de prélèvement SEPA, factures impayées), même si elles sont plus anciennes que les notifications affichées par la cloche. Une alerte marquée lue quitte le filtre ; la cloche reste rouge tant qu&apos;une alerte urgente n&apos;est pas lue.</li>
          <li><strong>Marquer comme lu</strong> : une notification ne passe en « lue » qu&apos;une fois l&apos;enregistrement confirmé. En cas d&apos;échec, elle reste non lue et un message propose de réessayer.</li>
          <li><strong>Préférences</strong> (roue dentée de la cloche) : pour chaque type de notification, cochez ou décochez l&apos;application et l&apos;email ; par défaut tout est activé. Choisissez aussi le résumé par email : quotidien (même réglage que le digest des Paramètres), hebdomadaire (chaque lundi, une seule fois par semaine) ou aucun. « Préférences enregistrées à … » ne s&apos;affiche qu&apos;après relecture de l&apos;enregistrement.</li>
          <li><strong>Alertes obligatoires</strong> : rejet de prélèvement SEPA, trop-perçu sur un paiement en ligne, échéance d&apos;un bail (date limite du congé), diagnostic arrivant à expiration, consentement bancaire à renouveler, webhook désactivé et messages de vos automatisations. Elles restent toujours envoyées.</li>
        </ul>
      </HelpSection>

      <HelpSection id="rapports" title="Rapports et exports">
        <p>
          Depuis le module <strong>Rapports</strong>, vous pouvez générer des rapports détaillés sur différents aspects de votre gestion :
        </p>
        <ul className="list-disc pl-5 space-y-2">
          <li><strong>Rapport de revenus</strong> : détail des loyers perçus par mois, par immeuble ou par locataire</li>
          <li><strong>Rapport d'occupation</strong> : taux d'occupation mensuel avec historique</li>
          <li><strong>Rapport d'impayés</strong> : analyse détaillée des retards de paiement</li>
          <li><strong>Rapport de trésorerie / cash-flow annuel</strong> : flux entrants et sortants classés par catégorie</li>
          <li><strong>Compte rendu de gestion</strong> : soldes arrêtés au 31 décembre de l&apos;exercice (un règlement, un avoir ou un rapprochement postérieur n&apos;y figure pas : une facture de décembre réglée le 3 janvier reste en attente), reprises de solde rapprochées jamais comptées en attente, taux de recouvrement calculé sur le net exigible (facturé moins avoirs) des factures de l&apos;exercice</li>
          <li><strong>Suivi mensuel</strong> : résultat net, taux de recouvrement, détail par locataire et exclusion des dépôts de garantie des indicateurs de recouvrement</li>
          <li><strong>Export FEC</strong> : fichier des écritures comptables au format réglementaire</li>
          <li><strong>Rapport de valorisation</strong> : évolution de la valeur du patrimoine</li>
        </ul>
        <p>
          Les rapports sont exportables en <strong>PDF</strong> ou <strong>Excel</strong>. Vous pouvez aussi planifier l'envoi automatique de rapports par email : l'envoi a lieu le 1er jour de chaque période (mois, trimestre, semestre ou année). Si une section n'a pas pu être générée, le courriel le signale ; si aucun destinataire n'a reçu le rapport, il est renvoyé au passage suivant. Chaque destinataire ne reçoit le rapport qu'une fois par période, même si l'envoi est repris après un incident ; chaque envoi figure dans les preuves d'envoi (type « Rapport programmé »). Si la messagerie d'un destinataire rejette le rapport (adresse inexistante, boîte pleine…), il n'est pas compté comme envoyé ni renvoyé pour la période : la planification l'indique sous « Dernier envoi », avec un lien vers les preuves d'envoi, pour que vous corrigiez l'adresse. Si vous désactivez ou supprimez une planification au moment de son envoi (échéance atteinte ou dans les heures qui suivent), la confirmation vous prévient qu'un rapport est peut-être en cours d'envoi : s'il a déjà commencé à partir, il sera envoyé quand même ; sinon, la pause l'arrête. Le rapport porte sur l'exercice et la période de son échéance, et non sur la date de l'envoi : un rapport mensuel de décembre 2026 renvoyé le 1er janvier 2027 après un incident reste « Exercice 2026 », pour tous les destinataires. Si une section manque dans le rapport envoyé, l'envoi n'est pas refait, mais l'anomalie est signalée à l'équipe technique. Quand une société est supprimée, ses planifications sont désactivées et plus aucun rapport ne part à son nom, même si la suppression a lieu pendant un envoi. Une planification remise en service après une pause rattrape la période en cours : si son échéance est passée pendant la pause et porte sur la période en cours, le rapport part au passage suivant (par exemple, pause le 30 novembre et remise en service le 1er décembre à 9 h : le rapport de décembre part le lendemain matin). Si ce rattrapage ne part qu'au début de la période suivante (par exemple, remise en service le 31 décembre dans l'après-midi), le rapport de décembre part le 1er janvier et celui de janvier le lendemain : aucune période n'est perdue. Les périodes antérieures ne sont pas rattrapées, et aucun destinataire ne reçoit deux fois le rapport d'une même période. Un rapport vide n'est pas envoyé : la planification passe à l'échéance suivante et affiche « Dernier passage : rien à signaler ». Chaque partie du rapport est vide dans les cas suivants : situation locative, aucun immeuble ; vacance locative, aucun lot ; état des impayés et balance âgée, aucune somme échue impayée ; compte rendu de gestion, aucune facture, aucun règlement, aucune charge sur l'exercice et aucune reprise de solde en attente ; suivi mensuel, aucune facture, aucun règlement et aucune charge sur l'exercice. Le rapport n'est considéré comme vide que si toutes ses parties le sont : un patrimoine sans mouvement fait donc toujours partir la situation locative ou la vacance locative si vous les avez choisies.
        </p>
        <p>
          Le <strong>suivi mensuel</strong> présente, par immeuble, le facturé net des avoirs, rangé au mois de la période louée (un appel de loyer de janvier émis le 20 décembre compte en janvier ; un avoir se déduit du mois de la facture qu'il corrige ; un mois peut être négatif quand un avoir n'est rattaché à aucune période), les encaissements de l'exercice et un détail par locataire. Chaque facture reste au nom du locataire auquel elle a été émise, même après un changement de locataire sur le lot ; les refacturations sans bail ont une ligne par locataire. Un locataire qui a seulement réglé dans l'année une facture plus ancienne a aussi sa ligne : la somme des lignes est égale au total. Dans le détail, les colonnes des mois donnent les montants en euros arrondis ; les colonnes Facturé, Encaissé et Solde restent au centime. Une facture passée en irrécouvrable reste facturée et ses encaissements restent comptés ; le reste non encaissé est indiqué comme perte sous le tableau. Exemple : appel de 1 000 €, avoir de 300 €, règlement de 700 € : facturé 700 €, encaissé 700 €, solde nul.
        </p>
        <p>
          <strong>Situation locative, vacance locative et rentabilité par lot</strong> appliquent les mêmes règles que le reste de l&apos;application, à la date du rapport (fin de l&apos;exercice pour un exercice passé) :
        </p>
        <ul className="list-disc pl-6 space-y-1">
          <li><strong>Loyer en vigueur</strong> : une révision validée ou un avenant de loyer saisi à l&apos;avance ne compte qu&apos;à partir de sa date d&apos;effet. Exemple : loyer de 1 000 € par mois, avenant enregistré en décembre qui le porte à 1 200 € au 1er janvier 2027 ; un rapport édité le 16 décembre 2026 affiche 1 000 € (12 000 € par an), celui du 1er janvier 1 200 €.</li>
          <li><strong>Bail sur plusieurs lots</strong> : chaque lot rattaché au bail (lot principal et lots secondaires) est compté comme occupé. Le loyer reste porté par le lot principal ; un lot secondaire apparaît occupé avec la mention « inclus lot … » ou « Occupé (avec le lot …) », sans loyer, pour ne jamais compter deux fois le loyer du bail. Un lot ajouté ou retiré par avenant compte à partir de la date d&apos;effet de l&apos;avenant.</li>
          <li><strong>Bail en contentieux</strong> : il occupe le lot tant que le locataire n&apos;est pas sorti (date de sortie renseignée et passée). Un bail résilié occupe le lot jusqu&apos;à la sortie du locataire.</li>
        </ul>
        <InfoBox type="tip">
          Le champ email du profil propriétaire permet de recevoir automatiquement les rapports programmés. Configurez-le dans la vue Propriétaire &gt; Profil.
        </InfoBox>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes sur le tableau de bord">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment personnaliser mon tableau de bord ?</p>
            <p>Le tableau de bord affiche automatiquement les données de la société active. Changez de société via le sélecteur en haut de page pour voir les données d'une autre société.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les données sont-elles en temps réel ?</p>
            <p>Oui, les indicateurs et graphiques sont recalculés à chaque chargement de la page avec les données les plus récentes.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment voir les données de toutes mes sociétés ?</p>
            <p>Utilisez la Vue Propriétaire qui consolide les données de toutes vos sociétés en un seul tableau de bord.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment exporter un rapport en PDF ?</p>
            <p>Module Rapports &gt; Sélectionnez le type de rapport et la période &gt; Générer. Le PDF est téléchargé automatiquement.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Quels types de rapports sont disponibles ?</p>
            <p>10 types : balance âgée, cash-flow annuel, compte-rendu de gestion, état des impayés, rentabilité par lot, récap charges locataire, situation locative, suivi mensuel, suivi travaux et vacance locative.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment planifier l'envoi automatique de rapports ?</p>
            <p>Rapports &gt; Planification. Définissez le type de rapport, la fréquence et les destinataires. Les rapports sont envoyés automatiquement par email selon le calendrier défini.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Que signifie le taux d'occupation ?</p>
            <p>C'est le pourcentage de lots occupés par un bail actif (bail en cours, renouvelé, en contentieux, ou résilié dont le locataire n'est pas encore sorti ; lots secondaires d'un bail compris). Un bail signé qui n'a pas encore commencé ne compte pas : le lot reste vacant jusqu'à la date de début, et son loyer n'entre pas dans les loyers mensuels HT. Un lot marqué « Occupé » sans aucun bail enregistré est compté occupé. 100% signifie que tous les lots sont loués. En dessous de 80%, une alerte orange apparaît pour signaler un taux de vacance élevé.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment interpréter l'indicateur de concentration des risques ?</p>
            <p>Si un locataire représente plus de 30% de vos revenus, c'est un risque de concentration. Si ce locataire part, vous perdez une part importante de vos revenus. Diversifiez votre base locative.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
