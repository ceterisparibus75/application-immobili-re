import { Zap } from "lucide-react";
import { HelpPageLayout, HelpSection, InfoBox } from "../_components/help-page-layout";

import { APP_NAME } from "@/lib/constants";

export const metadata = {
  title: "Automatisation et IA | Centre d'aide",
  alternates: { canonical: "/aide/automatisation" },
};

export default function AutomatisationPage() {
  return (
    <HelpPageLayout
      slug="automatisation"
      icon={<Zap className="h-6 w-6" />}
      title="Automatisation et IA"
      description="Workflows automatisés, assistant IA conversationnel, prédiction d'impayés, import intelligent et tickets de maintenance."
    >
      <HelpSection id="workflows" title="Workflows automatisés">
        <p>Dans Workflows, ouvrez « Assistant · Vérifier sans relancer » sur la dernière exécution à vérifier. Avec le droit de lecture des paramètres, choisissez une question pour relire le journal. Contrôlez la société, l’heure, l’étape et le canal. Le format v2 désigne le journal. La version de la pièce reste à vérifier dans le dossier. Le silence ne prouve ni remise ni échec.</p>
        <p>Si la revue est suspendue, actualisez la page et faites vérifier le justificatif avant toute décision. La réponse disparaît après une minute, à la fermeture ou au changement d’onglet. La case « Essayer sur des exemples fictifs » ouvre un exercice séparé. Le constat manuel éventuel reste une simulation. L’assistant ne relance rien et ne modifie aucun statut.</p>
        <p>
          Le module <strong>Workflows</strong> permet de créer, activer, exécuter et suivre des automatisations simples pour votre gestion locative. Depuis le menu <strong>Documents et réglages › Workflows</strong>, vous pouvez configurer un déclencheur, une première étape opérationnelle et consulter l'historique d'exécution.
        </p>
        <p className="font-semibold text-foreground mt-4 mb-2">Types de déclencheurs :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong>Événement</strong> — nouveau ticket du portail ou facture passée en retard par la tâche de relance. Vous pouvez limiter le déclenchement aux tickets urgents ou aux restes dus strictement supérieurs à un montant.</li>
          <li><strong>Planifié</strong> — indiquez la minute, l’heure, le jour du mois, le mois et le jour de semaine en UTC. Par exemple, <code>0 8 * * 1</code> correspond au lundi à 8 h UTC. Un créneau manqué ne sera pas rejoué.</li>
          <li><strong>Manuel</strong> — lancez une exécution depuis la liste. Une exécution manuelle ne fournit aucune donnée de facture ou de ticket.</li>
        </ul>
        <p className="font-semibold text-foreground mt-4 mb-2">Actions disponibles</p>
        <p>Choisissez une notification aux membres de la société, un email à une adresse fixe ou un webhook HTTPS. Un lancement manuel déclenche réellement l’action si ses conditions sont remplies.</p>
        <InfoBox type="info">
          Consultez les trois dernières exécutions. Une condition non satisfaite laisse les actions suivantes ignorées. Une erreur interrompt le traitement. Avant de relancer, vérifiez les actions déjà réalisées.
        </InfoBox>
        <p className="font-semibold text-foreground mt-4 mb-2">Exécution interrompue</p>
        <p>
          Chaque action est enregistrée avant et après son exécution. Si une exécution reste &laquo;&nbsp;En cours&nbsp;&raquo; plus de 15 minutes (coupure, incident technique), elle est reprise automatiquement : seules les actions non terminées sont exécutées, jamais celles déjà réalisées. Si l&apos;issue d&apos;une action est inconnue (un email a pu partir sans que son envoi soit enregistré), elle n&apos;est <strong>jamais renvoyée</strong> : l&apos;exécution passe &laquo;&nbsp;À vérifier&nbsp;&raquo; avec le nom de l&apos;action concernée et les actions suivantes ne sont pas exécutées. Contrôlez alors à la main (boîte d&apos;envoi, destinataire, outil appelé) avant de relancer. Une notification envoyée à plusieurs membres est suivie destinataire par destinataire : après une interruption, seuls les membres qui ne l&apos;ont pas encore reçue la reçoivent. <strong>Ne relancez pas une exécution interrompue</strong> : le bouton Exécuter reste désactivé tant qu&apos;une exécution est en cours ou interrompue, car une relance enverrait une seconde fois ce qui est déjà parti. Ce refus vaut aussi pour deux clics simultanés depuis deux fenêtres ou deux comptes : une seule exécution est lancée, l&apos;autre demande reçoit ce message. Une exécution planifiée ou déclenchée par un événement n&apos;est jamais bloquée par une exécution manuelle en cours : elle a son propre déclencheur.
        </p>
        <p className="mt-2">
          Si les actions ont été faites mais que la fin de l&apos;exécution n&apos;a pas pu être enregistrée (incident de base de données), le résultat réel s&apos;affiche quand même (par exemple &laquo;&nbsp;Workflow exécuté&nbsp;&raquo;), suivi de &laquo;&nbsp;L&apos;enregistrement de la fin de l&apos;exécution sera terminé automatiquement dans 15 minutes, sans refaire les actions. Ne la relancez pas.&nbsp;&raquo; L&apos;exécution reste &laquo;&nbsp;En cours&nbsp;&raquo; jusque-là, puis prend le statut correspondant au résultat de ses actions (&laquo;&nbsp;OK&nbsp;&raquo;, &laquo;&nbsp;Erreur&nbsp;&raquo; ou &laquo;&nbsp;À vérifier&nbsp;&raquo;) ; le nombre d&apos;exécutions et la date de dernière exécution (heure réelle de l&apos;exécution) sont mis à jour en même temps.
        </p>
        <p className="mt-2">
          Supprimer un workflow supprime aussi tout son historique, y compris une exécution en cours ou interrompue : elle n&apos;est alors ni poursuivie ni reprise, et les actions déjà faites restent faites. Si vous l&apos;aviez lancée à la main, le message &laquo;&nbsp;Le workflow a été supprimé pendant l&apos;exécution&nbsp;&raquo; s&apos;affiche.
        </p>
        <p className="mt-2">
          Une exécution manuelle ne fournit ni montant ni priorité : si le workflow commence par une condition sur ces données, elle n&apos;est pas remplie et le message &laquo;&nbsp;Condition non remplie : aucune action effectuée&nbsp;&raquo; s&apos;affiche au lieu de &laquo;&nbsp;Workflow exécuté&nbsp;&raquo;. Si aucune action n&apos;a été exécutée sans qu&apos;une condition soit en cause, le message &laquo;&nbsp;Aucune action effectuée&nbsp;&raquo; s&apos;affiche.
        </p>
        <p className="mt-2">
          Une facture passée en retard déclenche ses automatisations une seule fois, même si la tâche de relance est interrompue : le passage en retard est enregistré dans le journal d&apos;audit avec le changement de statut, et le déclenchement est retenté au passage suivant de la tâche de relance, c&apos;est-à-dire le lundi suivant (elle passe une fois par semaine), tant qu&apos;il n&apos;a pas abouti, sans doublon. Si la facture est déjà couverte (paiements ou avoirs) ou sans bail lors de ce premier passage, aucune automatisation n&apos;est déclenchée, même si elle redevient due plus tard sans nouveau passage en retard.
        </p>
      </HelpSection>

      <HelpSection id="assistant-ia" title="Assistant IA conversationnel">
        <p>
          L'<strong>Assistant IA</strong> (plan Enterprise) est un chatbot intelligent qui connaît votre patrimoine et peut répondre à vos questions en langage naturel.
        </p>
        <p className="font-semibold text-foreground mt-4 mb-2">3 onglets disponibles :</p>
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Chatbot</p>
            <p>Posez des questions en français sur votre gestion : &laquo; Quels locataires ont des impayés de plus de 30 jours ? &raquo;, &laquo; Quel est mon taux d'occupation sur la SCI Soleil ? &raquo;, &laquo; Résume l'activité du mois dernier &raquo;. L'assistant reçoit un résumé de la société active : immeubles (dix au plus) avec leur nombre de lots, nombre de locataires et de baux en cours, impayés échus (reste dû après règlements et avoirs) avec les locataires les plus exposés, et les derniers règlements et baux. Aucun IBAN ni coordonnée complète ne lui est transmis. Une question est limitée à 4 000 caractères ; une question refusée reste affichée mais n'est pas renvoyée, la conversation continue normalement. Une conversation peut se poursuivre sans limite : l'assistant ne tient compte que des derniers échanges (une vingtaine de messages au plus), et un message sous la zone de saisie signale quand les plus anciens ne sont plus pris en compte.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Générateur de courriers</p>
            <p>Décrivez le courrier souhaité et l'IA le rédige : sujet, corps avec mise en forme, références légales, ton adapté (courtois, formel, juridique) et résumé. Exemple : &laquo; Rédige une lettre de congé pour vente au locataire de l'Apt 2B &raquo;.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Prédiction d'impayés</p>
            <p>L'analyse porte sur chaque locataire ayant au moins un bail en cours (un locataire à plusieurs baux n'a qu'une fiche) et sur l'historique de paiement des 12 derniers mois. Elle calcule : un score de risque, le niveau de risque (faible/moyen/élevé/critique), la probabilité de défaut, le nombre de jours de retard prévisible et des recommandations d'action.</p>
            <p className="mt-2">Une facture qui n'est pas encore échue ne compte ni comme impayée ni comme retard. Le retard se compte de l'échéance au jour où les règlements et les avoirs couvrent le montant de la facture (ou jusqu'à aujourd'hui si elle n'est pas soldée) : un règlement partiel ne rend pas une facture « payée à temps », et une facture compensée par un avoir n'est pas une dette. Après un transfert de bail, chaque facture reste attribuée au locataire à qui elle a été émise : le repreneur n'hérite ni du solde ni des retards du cédant, et un cédant encore redevable apparaît avec la mention &laquo; ancien titulaire &raquo;. L'exposition totale est le reste dû des factures échues de tous les locataires évalués.</p>
            <p className="mt-2">Les 20 locataires les plus exposés (reste dû échu, puis retard) sont analysés par l'IA ; les autres sont évalués par un calcul de règles. Chaque fiche indique son origine (&laquo; Analyse IA &raquo; ou &laquo; Calcul de règles &raquo;). Une analyse ne consomme une opération IA que si l'IA est réellement sollicitée : sans locataire à analyser, rien n'est décompté.</p>
          </div>
        </div>
        <div className="rounded-lg border p-4 bg-muted/20 mt-4">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret — Prédiction d'impayés :</p>
          <p className="text-sm">
            L'IA analyse Jean Dupont : 3 retards de paiement sur 12 mois (5, 12 et 8 jours), montants moyens de 1 030 &euro;. Résultat : Score de risque 65/100, Niveau &laquo; Moyen &raquo;, Probabilité de défaut 35%, Retard prévisible 7 jours. Recommandation : &laquo; Mettre en place un prélèvement automatique SEPA pour sécuriser les paiements &raquo;.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="tickets" title="Tickets de maintenance">
        <p>
          Le module <strong>Tickets</strong> centralise toutes les demandes d'intervention technique, qu'elles viennent de vous, de vos gestionnaires ou directement des locataires via le portail.
        </p>
        <p>
          Dans <strong>Tickets locataires</strong>, choisissez <strong>Urgences à suivre</strong> pour afficher
          les demandes urgentes ouvertes, en cours ou en attente. Le compteur « À suivre » comprend les tickets
          en attente, en plus des tickets ouverts et en cours indiqués en haut de page. Les raccourcis remplacent les filtres.
        </p>
        <p>
          Choisissez <strong>Réponse à vérifier</strong> pour retrouver les tickets actifs dont le dernier message vient du
          locataire, du plus ancien message au plus récent. Une réponse hors application reste à vérifier. Les échanges
          simultanés sont à examiner dans la liste complète. Dans « À traiter », les tickets ouverts ou en attente restent suivis.
          Un message du locataire sur un ticket résolu ou en attente le remet en cours.
          Après actualisation, un ticket en cours revient si le locataire a écrit en dernier, même après un traitement
          personnel ou une mise de côté. En cas d’égalité des heures, vérifiez le fil. L’affectation est conservée.
          Une réponse du gestionnaire retire le ticket en cours de la file. Traiter ou ignorer la tâche ne change
          ni le statut du ticket ni le suivi des autres gestionnaires.
        </p>
        <p>
          « Retour depuis 48 h ou plus » sélectionne les derniers messages locataires sur les tickets actifs,
          selon le temps écoulé au chargement, week-ends compris. Ce seuil est indicatif. « Échanges simultanés »
          isole les fils à relire. Le tri par priorité départage les demandes de même priorité par création la plus ancienne.
        </p>
        <p>
          Ouvrez « Résolutions et clôtures de la sélection » pour lire le délai moyen des tickets datés,
          isoler les tickets résolus encore à clôturer après sept jours ou examiner les fermetures sans date de résolution.
          Ces repères ne changent aucun statut.
        </p>
        <p>
          Dans le calendrier préventif, combinez période et source. Le nombre d’échéances par jour inclut les sources
          masquées. Vous pouvez retirer une simulation sans perdre les autres.
          Dans la synthèse des sinistres, rapprochez le brut, les avoirs et le net hors devis.
          Vérifiez les factures entièrement compensées et les références d’avoirs répétées chez le même fournisseur
          avant de retenir un total. Deux références différentes peuvent encore désigner la même dépense.
        </p>
        <p>
          La synthèse des tickets actifs regroupe les résultats filtrés par catégorie et par ancienneté de création
          en périodes de 24 heures. Elle isole aussi les réponses urgentes à vérifier. Cliquez sur un groupe pour
          limiter la liste, puis quittez-le pour retrouver les filtres. Les groupes peuvent se recouper.
        </p>
        <p>
          Dans les prestataires de l’immeuble, comparez le délai médian et la part des réalisations ponctuelles
          en tenant compte du nombre de dates exploitables. Vérifiez le prochain passage et isolez les retards en cours.
        </p>
        <p>
          Dans le suivi des indemnités fictives, choisissez une date limite, un pourcentage ou un dossier à écarter.
          Sans date limite, les promesses non datées sont comprises. Modifier les soldes ou les dates du tableau
          réinitialise ces hypothèses. Les encaissements saisis restent inchangés.
        </p>
        <p>
          Les dates de création incluent les deux jours sélectionnés à l’heure de Paris. Triez les échanges
          du plus récent au plus ancien ou repérez les tickets actifs sans message depuis 168 heures.
          En l’absence de message, la création sert de repère. Actualisez pour recalculer.
        </p>
        <p>
          Dans le relevé des coûts, recherchez les mots du titre et fixez si besoin une fourchette TTC.
          Les coûts inconnus sont alors exclus. Ouvrez la répartition mensuelle pour voir les montants de la sélection.
        </p>
        <p>
          Dans le tableau fictif des sinistres, consultez le calendrier des contrôles, les soldes promis après un premier
          versement et le reste à charge des dossiers avec refus. Vous pouvez annuler le dernier ajout, remplacement
          ou retrait du tableau. La saisie en cours reste inchangée. Réinitialiser efface aussi cette possibilité.
        </p>
        <p>
          Dans « Suivi des demandes actives », repérez les tickets sans gestionnaire, deux messages successifs
          du locataire ou plusieurs demandes actives du même dossier locataire. Les demandes sont comptées avant
          les filtres. Un complément peut concerner un autre sujet. L’affectation d’une tâche reste indépendante.
        </p>
        <p>
          Dans « Coûts et points à vérifier », filtrez par prestataire visible et par avancement. La vue des règlements
          à vérifier retient les réalisations jusqu’à ce jour avec coût positif sans mention de paiement. Vérifiez les pièces.
          Triez les coûts dans les deux sens. Les montants inconnus apparaissent en dernier.
        </p>
        <p>
          Dans les sinistres fictifs, ouvrez « Pièces et interventions à suivre » pour préparer les justificatifs.
          Comparez les coûts facturés après avoirs au dernier devis valable. Les jours de retard des promesses
          sont calculés par rapport à la date de suivi choisie, sans rappel automatique.
        </p>
        <p>
          Dans l’échéancier des interventions, consultez les sept jours à partir d’aujourd’hui, les retards
          d’au moins sept jours ou les saisies sans date prévue depuis au moins sept jours. Les jours sont calendaires.
        </p>
        <p>
          Dans le tableau fictif des sinistres, comparez factures nettes et estimations. Vérifiez les factures
          signalées entre dossiers avant de retenir le total. La projection déduit les promesses dossier par dossier,
          sans transférer un excédent sur un autre sinistre. Seuls les montants reçus diminuent le reste actuel.
        </p>
        <p>
          Recherchez un numéro, un sujet ou un locataire, même sans les accents. Combinez le statut, la priorité et
          la catégorie, puis triez par date de création. La recherche couvre tous les tickets chargés de la société,
          y compris ceux au-delà des 50 premiers. « Afficher la suite » ajoute jusqu’à 50 résultats.
          « Effacer les filtres » rétablit la liste initiale. Ces choix temporaires ne modifient aucun ticket.
        </p>
        <p className="font-semibold text-foreground mt-4 mb-2">Statuts d'un ticket :</p>
        <div className="space-y-2">
          {[
            { status: "Ouvert", color: "bg-info-soft text-info", desc: "Demande reçue, en attente de prise en charge" },
            { status: "En cours", color: "bg-warning-soft text-warning", desc: "Intervention assignée et en cours de traitement" },
            { status: "En attente", color: "bg-muted text-foreground", desc: "En attente d'une information ou d'un prestataire" },
            { status: "Résolu", color: "bg-success-soft text-success", desc: "Intervention terminée avec succès" },
            { status: "Fermé", color: "bg-muted text-foreground", desc: "Ticket clôturé définitivement" },
          ].map((s) => (
            <div key={s.status} className="flex items-center gap-3">
              <span className={`text-xs font-medium px-2.5 py-0.5 rounded-full shrink-0 ${s.color}`}>{s.status}</span>
              <span className="text-sm">{s.desc}</span>
            </div>
          ))}
        </div>
        <p className="font-semibold text-foreground mt-4 mb-2">Priorités :</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><strong className="text-muted-foreground">Basse</strong> : demande non urgente (peinture, petit aménagement)</li>
          <li><strong className="text-info">Normale</strong> : intervention standard (robinet qui goutte, volet coincé)</li>
          <li><strong className="text-warning">Haute</strong> : problème impactant le confort (chauffage en panne, fuite modérée)</li>
          <li><strong className="text-danger">Urgente</strong> : danger ou dégât immédiat (fuite d'eau importante, panne électrique, effraction)</li>
        </ul>
        <p className="font-semibold text-foreground mt-4 mb-2">Catégories :</p>
        <p>Maintenance générale, Plomberie, Électricité, Chauffage, Nuisances, Parties communes, Document, Facturation, Assurance, Autre.</p>
        <div className="rounded-lg border p-4 bg-muted/20 mt-4">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Un locataire signale une fuite sous l'évier via le portail locataire. Le ticket est créé automatiquement : catégorie &laquo; Plomberie &raquo;, priorité &laquo; Haute &raquo;, statut &laquo; Ouvert &raquo;. Vous assignez le plombier M. Martin et passez le statut à &laquo; En cours &raquo;. Après l'intervention, vous passez à &laquo; Résolu &raquo; et le locataire est notifié.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="import-ia" title="Import intelligent (IA)">
        <p>
          Le module <strong>Import</strong> (plan Enterprise pour l'IA) permet d'importer vos données depuis des fichiers CSV, Excel ou directement depuis des PDF de baux.
        </p>
        <p>
          L'import IA analyse le contenu d'un PDF de bail et extrait automatiquement : le nom du locataire, l'adresse du lot, le montant du loyer, les dates de début et de fin, le type de bail et les charges. Vous vérifiez les données extraites, corrigez si nécessaire, puis validez — l'immeuble, le lot, le locataire et le bail sont créés en une seule opération.
        </p>
        <p>
          <strong>TVA :</strong> un taux lu ou saisi est conservé tel quel, y compris <strong>0 %</strong> (sur le loyer comme sur les honoraires de gestion). Seul un taux absent prend la valeur par défaut du type de bail : aucune TVA pour un bail d'habitation, 20 % pour un bail commercial ou professionnel, 20 % pour les honoraires de gestion.
        </p>
        <p>
          <strong>Contrôles :</strong> l'import applique les mêmes règles que la création d'un bail : abonnement actif, plafond de lots de votre plan si un nouveau lot est créé (abonnement du propriétaire compris), contrôles légaux du type de bail, lot principal et lots secondaires libres (deux imports simultanés ne peuvent pas louer le même lot), date de fin calculée au dernier jour du mois quand il le faut (bail d'un mois du 31 janvier : fin le 28 février).
        </p>
        <p>
          <strong>Archivage du PDF :</strong> une fois le bail créé, le PDF est déposé dans les documents du bail. Si ce dépôt échoue, l'écran de fin l'indique (« Le bail est créé, mais le PDF n'a pas été archivé ») et propose de <strong>déposer à nouveau le PDF</strong> : il est rattaché au bail déjà créé, sans nouvel import ni doublon de bail.
        </p>
        <InfoBox type="tip">
          L'import classique (CSV/Excel) est disponible sur tous les plans. L'import IA depuis PDF est réservé au plan Enterprise.
        </InfoBox>
      </HelpSection>

      <HelpSection id="api-publique" title="API publique et webhooks (Enterprise)">
        <p>
          L&apos;<strong>API publique</strong> donne à vos outils (comptabilité, tableur, outil décisionnel) un accès en lecture aux immeubles, lots, locataires, baux et factures d&apos;une société, et les prévient de certains événements par <strong>webhook</strong>. Elle est réservée à l&apos;offre Enterprise ; la documentation technique se trouve dans <strong>Documents et réglages › API / Développeurs</strong>.
        </p>
        <p className="font-semibold text-foreground mt-4 mb-2">Créer une clé API</p>
        <ul className="list-disc pl-5 space-y-1">
          <li>Un administrateur de la société ouvre <strong>Documents et réglages › Clés API et webhooks</strong>, nomme la clé puis clique sur <strong>Créer une clé</strong>.</li>
          <li>La clé (« mgk_… ») ne s&apos;affiche <strong>qu&apos;une seule fois</strong> : copiez-la aussitôt. {APP_NAME} n&apos;en conserve qu&apos;une empreinte et ne peut pas vous la redonner ; en cas de perte, créez-en une autre.</li>
          <li>Votre outil la transmet dans l&apos;en-tête <code>Authorization: Bearer &lt;clé&gt;</code>. Elle ne donne accès qu&apos;aux données de cette société.</li>
          <li>Cochez <strong>Lecture seule</strong> avant de créer la clé si l&apos;outil n&apos;a besoin que de consulter : toute tentative de création, de modification ou de suppression (par exemple d&apos;un webhook) est alors refusée. La liste indique pour chaque clé « Lecture seule » ou « Lecture et écriture ».</li>
          <li><strong>Révoquer</strong> coupe l&apos;accès immédiatement et définitivement. La liste indique la date de dernière utilisation de chaque clé.</li>
        </ul>
        <p className="font-semibold text-foreground mt-4 mb-2">Webhooks</p>
        <p>
          Indiquez une adresse HTTPS publique et cochez les événements voulus : nouvel immeuble, nouveau locataire, locataire modifié, nouveau bail, <strong>bail résilié</strong> (sortie effective du locataire), <strong>facture émise</strong> (validée et numérotée), <strong>facture entièrement réglée</strong>, <strong>facture passée en retard</strong> et <strong>règlement enregistré</strong> (saisie, rapprochement bancaire, paiement en ligne, prélèvement). Chaque événement n&apos;est envoyé qu&apos;une fois l&apos;opération enregistrée. Un secret de signature s&apos;affiche une seule fois : votre outil s&apos;en sert pour vérifier que chaque envoi vient bien de {APP_NAME}. En cas d&apos;échec, l&apos;envoi est retenté jusqu&apos;à six fois en 15 heures ; le <strong>journal des livraisons</strong> montre le résultat de chaque envoi.
        </p>
        <p className="mt-2">
          Après <strong>15 essais d&apos;envoi échoués d&apos;affilée</strong>, le webhook est <strong>désactivé automatiquement</strong> (badge « Désactivé (échecs) ») et les administrateurs de la société reçoivent une notification et un courriel. Une fois l&apos;adresse de réception corrigée, cliquez sur <strong>Réactiver</strong> : le compteur d&apos;échecs repart de zéro. Le bouton <strong>Désactiver</strong> suspend un webhook sans le supprimer.
        </p>
        <InfoBox type="warning">
          Si l&apos;abonnement n&apos;est plus Enterprise ou n&apos;est plus actif, l&apos;API est suspendue dans la minute : les appels sont refusés, sans que les clés soient supprimées. Une clé révoquée est refusée immédiatement. Les adresses internes (localhost, réseaux privés, adresses IP) sont refusées pour les webhooks.
        </InfoBox>
        <div className="rounded-lg border p-4 bg-muted/20 mt-4">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret :</p>
          <p className="text-sm">
            Votre expert-comptable veut récupérer chaque mois les factures de la SCI Soleil. Vous créez la clé « Cabinet comptable » et la lui transmettez par un canal sûr. Son logiciel appelle <code>/api/v1/invoices?from=2026-11-01&amp;to=2026-11-30</code> et reçoit les factures de novembre, 100 par page au plus. À la fin de la mission, vous révoquez la clé.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="indices" title="Indices INSEE">
        <p>
          L'onglet <strong>Indices INSEE</strong> de l'écran <strong>Révisions</strong> suit les 4 indices de référence pour les révisions de loyer :
        </p>
        <div className="rounded-lg border overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left px-4 py-2.5 font-semibold">Indice</th>
                <th className="text-left px-4 py-2.5 font-semibold">Usage</th>
                <th className="text-left px-4 py-2.5 font-semibold">Délai de publication</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              <tr><td className="px-4 py-2 font-medium">IRL</td><td className="px-4 py-2">Baux d'habitation</td><td className="px-4 py-2">~45 jours après le trimestre</td></tr>
              <tr><td className="px-4 py-2 font-medium">ILC</td><td className="px-4 py-2">Baux commerciaux</td><td className="px-4 py-2">~90 jours après le trimestre</td></tr>
              <tr><td className="px-4 py-2 font-medium">ILAT</td><td className="px-4 py-2">Baux tertiaires (bureaux)</td><td className="px-4 py-2">~90 jours après le trimestre</td></tr>
              <tr><td className="px-4 py-2 font-medium">ICC</td><td className="px-4 py-2">Indice du coût de la construction</td><td className="px-4 py-2">~90 jours après le trimestre</td></tr>
            </tbody>
          </table>
        </div>
        <p className="mt-4">
          Les indices sont synchronisés automatiquement le 1er de chaque mois via l'API INSEE. Quand un nouvel indice est publié, {APP_NAME} calcule automatiquement les révisions de loyer dues et les affiche dans le module Révisions.
        </p>
        <div className="rounded-lg border p-4 bg-muted/20 mt-4">
          <p className="text-sm text-foreground mb-2 font-semibold">Exemple concret — Révision de loyer :</p>
          <p className="text-sm">
            Bail indexé IRL T1, loyer de base 950 &euro;. IRL T1 2025 = 143,46, IRL T1 2026 = 145,81. Nouveau loyer = 950 &times; (145,81 / 143,46) = 965,56 &euro;. L'application propose cette révision, vous la validez en un clic et le nouveau loyer est appliqué automatiquement sur les prochaines factures.
          </p>
        </div>
      </HelpSection>

      <HelpSection id="faq" title="Questions fréquentes">
        <div className="space-y-3">
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les workflows sont-ils disponibles sur tous les plans ?</p>
            <p>Le suivi des workflows et les automatisations opérationnelles sont disponibles selon le plan. Un administrateur de société peut créer et activer une automatisation dans la page Workflows.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">L'assistant IA peut-il accéder à toutes mes données ?</p>
            <p>L'assistant IA accède uniquement aux données de la société active. Il respecte les mêmes règles de permissions que votre rôle utilisateur. Il ne peut pas modifier de données, seulement les consulter et vous répondre.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Les locataires peuvent-ils créer des tickets depuis leur portail ?</p>
            <p>Oui, le portail locataire inclut un bouton &laquo; Signaler un problème &raquo; qui crée automatiquement un ticket avec la catégorie et la description saisies par le locataire. Le gestionnaire reçoit une notification.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">Comment rattraper des révisions de loyer oubliées ?</p>
            <p>Ouvrez la fiche du bail, bloc <strong>Indexation</strong>, puis cliquez sur <strong>Préparer la révision</strong>. L'application calcule une seule révision sur la dernière échéance passée, avec l'indice correspondant : les échéances plus anciennes non traitées sont absorbées, sans rappel rétroactif année par année. Vous validez ensuite la révision depuis <strong>Révisions</strong>.</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="font-semibold text-foreground mb-1">La prédiction IA est-elle fiable ?</p>
            <p>La prédiction est basée sur l'historique réel des 12 derniers mois de paiement du locataire. C'est un indicateur de tendance utile pour anticiper les risques, mais pas une certitude. Utilisez-la comme aide à la décision, pas comme verdict définitif.</p>
          </div>
        </div>
      </HelpSection>
    </HelpPageLayout>
  );
}
