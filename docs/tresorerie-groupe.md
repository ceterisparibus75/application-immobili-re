# Trésorerie groupe

Depuis Cash-flow ou Prévisionnel, ouvrir `/comptabilite/previsionnel`. Sur une base de validation isolée, appliquer la migration `20261224120000_treasury_plan` et régénérer Prisma. La table conserve uniquement des hypothèses versionnées par société. Les sauvegardes sont auditées. Aucune écriture comptable ni instruction bancaire.

Le groupe correspond aux sociétés actives du profil dans le même univers de démonstration ou de production. Il faut au minimum le rôle COMPTABLE et la lecture des modules comptabilité, banque, charges, baux, patrimoine, facturation et documents. Les droits d’écriture banque et comptabilité permettent d’enregistrer. Les autres simulations restent dans la page.

## Revue du matin

Dans Prévisionnel, chaque prêt signalé dispose du lien « Ouvrir la fiche », y compris sans tableau. Vérifiez la société et le prêteur. La navigation sélectionne cette société. Dans la fiche, choisissez « Retour au prévisionnel » pour reprendre la société initiale, les filtres et la simulation dans le même onglet. Actualiser le prévisionnel conserve aussi les réglages et hypothèses valides dans le stockage temporaire de cet onglet. Seul un enregistrement explicite modifie le plan partagé. Une version plus récente du plan garde la priorité. Actualiser la fiche ouverte depuis une alerte conserve aussi le retour dans cet onglet. Dans Suivi des échéances, filtrez par date, sens ou nature et cherchez un libellé. Les totaux portent sur les résultats affichés, avant décalage du scénario. Effacer les filtres conserve la simulation. Dans Emprunts, recherchez un prêt, filtrez le prêteur ou la tâche et classez les prochaines échéances. Le sous-total des lignes connues reste provisoire en cas d’alerte. Dans Prévisionnel, la vue à 30 jours compare les deux minima et indique les jours en négatif. Choisissez une date ou une des trois plus grosses sorties pour lire les mouvements du scénario. Dans Prévisionnel, ouvrez « Tester un mouvement » pour estimer les effets d’une dépense ou d’une entrée supplémentaire sur 30 jours. Choisissez un seuil et une date. L’essai est temporaire et indépendant du plan. Dans Emprunts, ouvrez « Calendrier des prêts sélectionnés » pour examiner les parts encore ouvertes du mois courant aux onze mois suivants. Dans la liste, choisissez capital, intérêts ou assurance, indiquez un minimum en euros et triez les montants. Totaux par jour suit cette sélection. Réinitialiser la liste conserve le périmètre et le scénario. La fiche du prêt sépare les dates passées à vérifier de la prévision sur 30 jours. Les montants issus d’un tableau incomplet sont provisoires. Abandonner ce brouillon revient au dernier plan chargé ou enregistré de la société sélectionnée après confirmation.

Un échéancier à vérifier rend la prévision provisoire. Comparez les périodes, les dates, les composantes et le capital restant dû au tableau du prêteur. Les lignes payées et celles au-delà de la projection servent au contrôle. Les montants prévus restent fondés sur les parts saisies encore ouvertes. Aucune échéance ne se crée ni ne se supprime automatiquement.

Dans Prévisionnel, ouvrez « Comprendre le manque » sous le minimum négatif pour lire le solde avant les mouvements du jour, les entrées et les sorties du scénario. Si le groupe est positif, choisissez le compte débiteur. Les prêts sans tableau sont signalés et leurs mensualités ne sont pas incluses. Dans Emprunts, vérifiez la date passée la plus ancienne et le détail du prochain montant à régler. Les parts déjà réglées sont exclues.

Sur téléphone, les avis bancaires affichent séparément les dates de réussite, de tentative et de consentement. Dans le prévisionnel, toucher le compte en déficit affiche son identité complète sous les filtres. Les encours sont regroupés en fiches par établissement sous 768 pixels de largeur. Les flux bancaires suivent la même présentation par compte. Sur petit écran, la fiche du prêt place les actions sous son titre.

1. Dans Banque, vérifier la dernière réussite et la tentative par compte Powens ou Qonto. Dès 48 heures sans réussite renseignée, comparer au relevé. Un avis de consentement proche est un risque, une erreur signalée concerne le dernier passage. Aucun renouvellement automatique.
2. Dans Prévisionnel, regarder le premier jour négatif et le minimum des soldes de clôture journaliers, sur 13 semaines puis 12 mois. Les comptes débiteurs sont cliquables même si le groupe reste positif. Un solde provisoire appelle une vérification. Si la base est inconnue, aucun minimum ne peut être établi. Le calcul ne déduit pas une seconde fois la réserve. Il ne couvre ni l’ordre intrajournalier des mouvements ni les flux non renseignés.
3. Exemple fictif avec 1 000 € disponibles, 1 250 € de travaux le 2 et 800 € de loyer le 5. Il faut couvrir 250 € le 2 malgré 550 € en clôture de semaine. Si le loyer est décalé et 20 € d’assurance tombent le 6, le besoin atteint 270 €.
4. Dans Emprunts, contrôler d’abord les lignes passées à vérifier, puis la prochaine date de chaque prêt actif. La fenêtre de 30 jours commence aujourd’hui à Paris. Les parts réglées sont écartées. Un prêt sans tableau ou dont les parts ouvertes ne concordent pas avec le total appelle une vérification. Un reste de 200 € sur 1 100 € après 900 € de capital réglé comprend ici 180 € d’intérêts et 20 € d’assurance. Ne pas ajouter le total de l’écran au prévisionnel, qui lit déjà le tableau.

## Lecture

- Tous les calculs utilisent des centimes d’euro et des journées de Paris. Les horizons glissants commencent aujourd’hui. Le réel utilise la valeur bancaire, à défaut la date d’opération. Le comparatif reconstitue les échéances actuelles sans figer un budget historique.
- Le solde comptabilisé doit correspondre au solde initial augmenté des mouvements. Un compte manquant, un écart, une reprise incomplète ou une valeur future rendent le disponible incertain. Vérifier les comptes signalés, notamment les synchronisations absentes ou vieilles de plus de 48 heures.
- Déclarer les blocages hors réservations. Pour une dépense déjà réservée, cocher la réservation sur le flux négatif. Elle réduit le disponible une seule fois jusqu’au rapprochement. Le compte unique ou celui choisi par défaut reçoit les échéances non affectées. Un immeuble filtre les flux sans lui attribuer le compte entier.
- La réserve couvre par défaut trois mois glissants de dette, charges et taxes ouvertes, majorés du complément mensuel hors échéancier. Les dépenses imprévues frappent le premier jour. Les impayés sont reportés à aujourd’hui puis décalés ou exclus selon le scénario. La vacance vise les loyers théoriques. Vérifier les périodes partielles et les baux délégués. Le solde créditeur de TVA du 4455 est positionnée à titre indicatif aujourd’hui. Ne saisir que des flux complémentaires absents des sources.
- Saisir une même référence de paire sur deux virements opposés de sociétés distinctes. Seules les paires non ambiguës sont neutralisées au groupe. Une convention commune et deux plafonds positifs permettent une suggestion indicative à contrôler. Les propositions ne sont pas cumulables.
- Pour chaque opération ponctuelle, indiquer l’identifiant de transaction ou la référence externe stable sur le même compte. Un retrait exige un justificatif GED. Le net doit correspondre au crédit. Les demandes sont exclues des entrées prévues. Saisir les distributions séparément.
- Pour rejouer un relevé manuel, conserver les identifiants bancaires originaux. Sans référence commune, vérifier manuellement les ressemblances signalées avant import. Aucun rapprochement sur le seul libellé, montant ou jour.

## Vérifier le disponible avant de décider

Dans Prévisionnel, choisir une société puis ouvrir « Hypothèses, réserve et opérations ». Les paramètres sont propres à chaque compte et ne modifient aucune écriture bancaire.

- Par défaut, le montant transmis est le solde comptabilisé. Le disponible correspond au comptabilisé moins les blocages permanents et les réservations encore ouvertes. Une réservation n’est plus déduite dans les sorties futures.
- Choisir « Solde net des réservations déclarées » uniquement si le montant transmis par la banque les inclut déjà. La somme du solde transmis et de ces réservations doit alors correspondre au solde initial augmenté des mouvements comptabilisés, au centime près. Si l’historique est incomplet ou si cet écart subsiste, le disponible du compte et les totaux qui en dépendent sont inconnus. Les comptes indépendants restent consultables.
- Pour une dépense déjà prévue, sélectionner « Échéance déjà prévue » sur le flux négatif. Le lien remplace cette seule échéance dans la simulation. Une ligne ne peut couvrir qu’une échéance entière, sur un compte et un immeuble compatibles. Aucun rapprochement automatique par ressemblance.
- Indiquer la référence bancaire stable pour libérer la réservation au débit. Une réservation sans référence ni échéance reste à vérifier manuellement et suspend les suggestions d’arbitrage. Deux références qui désignent le même débit, un écart de montant ou un lien disparu imposent une vérification.
- Le tableau des soldes sépare les réservations des autres blocages et respecte les filtres de banque et de compte. Une tension locale antérieure à celle du groupe est signalée en haut du tableau. Les montants des différents niveaux ne se cumulent pas.

## Recette fictive

Vérifier 1 000 € comptabilisés, deux débits de 20 et 35 € dont le premier réservé, 980 € disponibles puis 945 € après paiement. Rejouer les deux références et vérifier deux lignes sans reliquat. Demander 10 000 € en S1 avec 200 € de frais. Vérifier un seul crédit de 9 800 € en S3 et une distribution de 40 € en S4. Comparer les exports CSV et Excel après filtrage.

## Suivi automatique et courriels

La tâche `/api/cron/treasury-watch` est programmée à 07 h 45 UTC chaque jour, après la synchronisation bancaire prévue à 06 h UTC. Elle nécessite le secret de tâche planifiée et le service de courriel MyGestia. Elle écarte les démonstrations et les sociétés inactives. Elle relit les données des sociétés ayant un plan ou un gestionnaire actif et contrôle chaque journée des 12 prochains mois, y compris les 13 premières semaines. Seules les hypothèses enregistrées s’appliquent.

Le tableau affiche le dernier passage enregistré par société. Les gestionnaires actifs ayant le rôle GESTIONNAIRE et tous les droits de lecture du prévisionnel reçoivent au plus un courriel groupé par jour de Paris tant qu’une tension est détectée. Un administrateur ou un propriétaire sans ce rôle ne reçoit pas de copie. Pour suspendre les courriels, ouvrir Notifications puis Préférences et désactiver le risque de franchissement de la réserve dans Banque. Le contrôle continue. Les incidents de transport sont consignés et le risque est réévalué le lendemain.

Le courriel présente le premier déficit par scénario et par périmètre, sa date et sa cause. Un solde inconnu ne déclenche pas de déficit fictif. Une tension sur un seul compte appelle une vérification interne. Pour un déficit de société, les options privilégient le scénario de base, puis le dégradé si seul celui-ci est touché. Chaque proposition exige une convention commune, deux plafonds et une contrepartie accessible dont les comptes restent au-dessus de leur réserve dans les deux scénarios. Les données bancaires incertaines ou anciennes empêchent le chiffrage. Les montants ne sont pas cumulables. Aucune instruction bancaire n’est émise.

La recette automatisée dans `src/lib/treasury/monitor-postgres.test.ts` utilise une base éphémère et un service de courriel simulé.

## Arbitrages entre sociétés

Appliquer la migration `20261225120000_treasury_arbitrage` en validation et régénérer Prisma avant de lancer le contrôle quotidien. Le suivi se trouve dans Prévisionnel, rubrique **Suivi des arbitrages**. L’affichage exige la lecture de la trésorerie des deux sociétés. Au moins un gestionnaire actif habilité sur les deux sociétés doit pouvoir décider. La simulation locale reste indicative.

1. Le contrôle quotidien conserve les propositions calculées à 12 mois. Un refus ou une annulation suspend la même proposition pendant sept jours. Une modification du besoin ou de la convention entraîne un nouveau contrôle.
2. Le gestionnaire commun choisit les comptes et valide ou refuse. Le serveur recalcule le besoin, les plafonds et la réserve des deux scénarios. Une seule avance peut être en cours par société. Les autres options deviennent caduques. Les deux prévisions apparaissent à la validation. Le disponible réel ne change pas.
3. La validation ne transmet rien à la banque. Si le virement est réalisé en dehors de MyGestia, conserver le code MG affiché comme référence ou comme mot distinct du motif. L’annulation du suivi ne révoque aucun ordre bancaire. Elle est bloquée dès qu’une opération associée est détectée.
4. Le contrôle quotidien et le bouton de vérification relisent les relevés déjà importés. Chaque côté doit correspondre au compte, au signe, au montant exact et à une date de valeur au plus tôt le jour de la validation. À défaut de date de valeur, la date d’opération est utilisée. Une référence absente peut être remplacée par une sélection explicite de l’identifiant MyGestia du mouvement importé. Un doublon ou une incohérence nécessite de vérifier les relevés.
5. Le premier mouvement apure uniquement la prévision correspondante. Le suivi continue par courriel selon les préférences tant que l’autre côté manque. Le statut Réalisé requiert les deux mouvements. Seule la consolidation élimine la paire. La décision et les transitions sont journalisées. Le rapprochement de trésorerie ne crée aucune écriture et ne valide pas les rapprochements comptables des factures.

## Avances et remboursements

Appliquer la migration `20261225140000_treasury_advance` en validation puis régénérer Prisma. La tâche de trésorerie existante assure le suivi quotidien.

- Dans les hypothèses de chaque société, cocher « Associer les conditions de remboursement » et reporter les clauses de la convention. La validation vérifie la concordance des deux paramétrages et les fige pour cette avance. Si les deux étaient absents, le gestionnaire commun peut confirmer les conditions une seule fois après le versement. Une absence de taux ne vaut pas gratuité.
- Le calcul part de la date de valeur du crédit de l’emprunteur et exclut le jour du remboursement crédité chez le prêteur. La date d’opération sert de repli quand la valeur est inconnue. La convention indique la durée en jours, la base ACT/360 ou ACT/365, la priorité entre intérêts et capital et le maintien des intérêts ordinaires ou leur arrêt à l’échéance.
- Dans Suivi des arbitrages, chaque versement utilise une nouvelle référence MR affichée sur l’avance. Les deux opérations importées doivent être opposées, porter le même code et utiliser les comptes d’origine en sens inverse. Si le code manque, le gestionnaire habilité dans les deux sociétés peut lier les identifiants des deux mouvements après contrôle. Un paiement partiel réduit le capital selon la priorité choisie. Le calcul est reconstitué à partir des relevés, sans créer d’écriture comptable.
- Le récapitulatif de trésorerie prévient le gestionnaire à J−7 puis quotidiennement à partir de l’échéance. Toute anomalie déclenche également un rappel quotidien. Le suivi s’arrête quand le capital, les intérêts et les pénalités sont soldés et les anomalies levées. Une alerte de réserve indépendante peut subsister.

## Clauses de calcul

Dans Prévisionnel, ouvrir chaque société puis les hypothèses de la convention. Reporter les mêmes clauses sur les deux sociétés. Les réglages facultatifs restent désactivés pour les conventions à taux fixe simple existantes. La validation fige les clauses pour chaque avance. Les conditions déjà enregistrées ne sont pas remplacées rétroactivement. Les calculs assistent le contrôle du gestionnaire et ne certifient pas la validité juridique d’une clause.

### Révision du taux

Saisir le nom de l’indice, la marge en points de pourcentage et les bornes du taux final. Chaque période d’application inclut le début et exclut la fin. Le gestionnaire renseigne la valeur de l’indice au millième de point, y compris si elle est négative. La marge et les bornes sont au centième de point. Le calcul ajoute la marge puis applique le plancher et le plafond. La plage du taux final est comprise entre 0 et 100 %.

Après le versement, un gestionnaire habilité sur les deux sociétés peut compléter les périodes non couvertes dans Suivi des arbitrages. Vérifier la source et les dates avant confirmation. Les saisies confirmées sont définitives et les chevauchements refusés. Si une valeur nécessaire manque, le solde chiffré est suspendu et le rappel indique le premier jour manquant. Le calcul reprend dès que les valeurs sont disponibles.

### Indices BCE des avances

Dans Prévisionnel, choisir la source dans les conditions de taux variable des deux sociétés avant approbation. Pour une avance déjà versée, un gestionnaire des deux sociétés peut confirmer définitivement la source dans « Automatiser les périodes manquantes ». Vérifier le contrat et les droits d’utilisation des données avant activation. Aucune déduction automatique à partir du nom. Les périodes manuelles prévalent, y compris lors du rattrapage.

Le contrôle quotidien existant interroge [le portail de données BCE](https://data.ecb.europa.eu/) après rapprochement et avant les courriels. Il envoie uniquement une clé de série et une plage de dates. Les bornes sont le jour du crédit puis le premier jour civil de chaque période. Pour l’[€STR](https://www.ecb.europa.eu/stats/financial_markets_and_interest_rates/euro_short-term_rate/html/eurostr_qa.en.html), on utilise la date de référence précédant la dernière publication prévue au calendrier TARGET standard. Pour la facilité de dépôt, on utilise le taux du jour. Pour l’Euribor 1, 3, 6 ou 12 mois, seules les moyennes mensuelles décalées de 1 à 12 mois sont proposées. Pour les cotations quotidiennes, voir ci-dessous. Les révisions anniversaires et les calendriers spécifiques nécessitent une saisie manuelle.

Le détail conserve la date de référence, la valeur publiée et le dernier contrôle. L’arrondi au millième de point se fait au plus proche, les demi-unités à l’opposé de zéro. Le seuil en points de base compare deux indices arrondis avant marge et bornes. Aucun seuil de variation ne peut être vérifié sans valeur précédente. Une publication manquante ou un saut supérieur au seuil suspend l’ajout de la période. Vérifier la source puis compléter manuellement si nécessaire. Une correction historique est signalée sans recalcul rétroactif et sans bloquer les autres publications valides. Une correction persistante requiert une revue hors application. Après deux tentatives en cas de panne, reprise au contrôle quotidien suivant. Les anomalies apparaissent dans le suivi et le récapitulatif quotidien des gestionnaires habilités ayant activé les notifications de trésorerie.

### Capitalisation

Activer uniquement si les intérêts sont échus et capitalisables à chaque anniversaire selon la clause applicable. Vérifier les conditions de [l’article 1343-2 du Code civil](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032035261). La capitalisation intervient après les paiements du jour anniversaire. Un anniversaire du 29 février est ramené au 28 février les années non bissextiles. Les intérêts capitalisés sont compris dans les intérêts restant dus. Ils entrent dans la base de la période suivante et sont imputés en priorité parmi les intérêts réglés. Les fractions de centime restent dans le cumul, arrondi au centime le plus proche à chaque arrêté.

### Retard

Vérifier le fait générateur, la mise en demeure le cas échéant et les conditions de [l’article 1231-5 du Code civil](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032010131). Par défaut, une pénalité activée attend la confirmation de la date d’effet par le gestionnaire commun. Le mode à échéance exige une sélection explicite. Le début retenu est la date la plus tardive entre la fin de franchise et la date d’effet confirmée. Un règlement à cette date ne supporte aucun jour de retard.

Les pénalités portent sur le capital d’origine restant dû, hors intérêts et pénalités. Le forfait s’ajoute une seule fois après le premier jour écoulé. Le plafond facultatif s’applique au cumul du forfait et du taux annuel de retard, avant déduction des pénalités réglées. Choisir l’imputation en premier ou en dernier. Les pénalités peuvent compléter les intérêts ordinaires ou leur succéder si ces derniers cessent à l’échéance.

Dans le détail par période, vérifier les jours, l’assiette, le taux effectif, les intérêts, les montants capitalisés et les pénalités. Les courriels reprennent les composantes du solde. Aucune facture, écriture ou instruction bancaire n’est générée.


### Cotations quotidiennes Euribor des avances

Les séries quotidiennes ACT/360 à 1 semaine et 1, 3, 6 ou 12 mois sont distinctes des moyennes mensuelles. Pour un usage commercial, vérifier la [licence EMMI](https://www.bundesbank.de/en/statistics/money-and-capital-markets/interest-rates-and-yields/money-market-rates) et les droits des fournisseurs avant de définir `EURIBOR_DAILY_LICENSED=true` côté serveur. Sans activation, aucune requête Euribor quotidienne ne part. Le gestionnaire reçoit une alerte si une avance concernée est en cours.

Dans Prévisionnel, choisir la cotation quotidienne, la cadence et le recul de 0 à 5 jours TARGET (2 proposés, à vérifier). Le point de départ est la date de révision, ramenée au jour TARGET précédent si elle est fermée, puis décalée du recul choisi. La base du calcul des intérêts reste celle de la convention. Aucune conversion automatique des conventions en cours.

Le contrôle de 07 h 45 UTC et les reprises ciblées de 14 h 45 et 18 h 45 UTC interrogent en parallèle la Bundesbank (BBIG1) et les deux rapports XML de la [Banque de Finlande](https://www.suomenpankki.fi/en/statistics/interest-rates-and-exchange-rates/euribor-rates). Trois tentatives par flux en cas de panne ou format invalide, avec un délai maximal de 12 secondes par tentative. Les passages ciblés ne relancent ni les rapprochements ni les propositions. Vérifier la configuration du planificateur et l’accès HTTPS aux deux fournisseurs.

La Bundesbank est prioritaire. L’historique finlandais puis la dernière publication complètent les dates absentes. Une divergence bloque la nouvelle période. Une correction d’une valeur utilisée est signalée sans écraser l’historique. Une date manquante reste en attente jusqu’au contrôle de l’après-midi du jour TARGET suivant. En particulier J et J−1 peuvent laisser un solde temporairement indisponible. Aucun remplacement par une moyenne, un taux antérieur ou zéro.

En cas d’échec global, de divergence, de publication absente après ce délai ou de dépassement du seuil, l’alerte est intégrée au suivi de trésorerie par courriel des gestionnaires habilités sur les deux sociétés. Une liste d’anomalies identique est dédupliquée pour la journée. Le rétablissement des flux permet de compléter les périodes manquantes au contrôle suivant.

### Suivi du prévisionnel

Le contrôle quotidien enregistre une seule référence par société hors démonstration et par jour dans TreasuryForecast. Il fige les flux de base et dégradés à partir du lendemain pour douze mois, sans libellé bancaire ni document. Une relance le même jour ne remplace jamais cette référence. Une réservation diminue une seule fois le disponible et reste attendue dans le comparatif bancaire jusqu’au débit.

Dans Prévisionnel, choisir la société puis le compte et l’horizon de 13 semaines ou 12 mois. Les échéances ouvertes sont filtrables par retard. L’écart correspond au net bancaire réel moins le net prévu avant le début de la période. Le comparatif s’arrête hier. Une couverture partielle commence le lendemain de la première référence disponible. Sans référence exploitable, aucun écart n’est inventé. Le premier écart de la veille devient donc disponible deux jours après le démarrage. Les simulations ne réécrivent pas l’historique.

## Trésorerie des emprunts sur 13 semaines

Dans Emprunts, [simuler une réserve et un apport retardé](couverture-emprunts.md) sur les seuls débits connus de la sélection. Hypothèses temporaires, sans mouvement ni modification du prévisionnel.
