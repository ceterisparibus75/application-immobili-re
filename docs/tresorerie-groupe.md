# Trésorerie groupe

Depuis Cash-flow ou Prévisionnel, ouvrir `/comptabilite/previsionnel`. Sur une base de validation isolée, appliquer la migration `20261224120000_treasury_plan` et régénérer Prisma. La table conserve uniquement des hypothèses versionnées par société. Les sauvegardes sont auditées. Aucune écriture comptable ni instruction bancaire.

Le groupe correspond aux sociétés actives du profil dans le même univers de démonstration ou de production. Il faut au minimum le rôle COMPTABLE et la lecture des modules comptabilité, banque, charges, baux, patrimoine, facturation et documents. Les droits d’écriture banque et comptabilité permettent d’enregistrer. Les autres simulations restent dans la page.

## Lecture

- Tous les calculs utilisent des centimes d’euro et des journées de Paris. Les horizons glissants commencent aujourd’hui. Le réel utilise la valeur bancaire, à défaut la date d’opération. Le comparatif reconstitue les échéances actuelles sans figer un budget historique.
- Le solde comptabilisé doit correspondre au solde initial augmenté des mouvements. Un compte manquant, un écart, une reprise incomplète ou une valeur future rendent le disponible incertain. Vérifier les comptes signalés, notamment les synchronisations absentes ou vieilles de plus de 48 heures.
- Déclarer les blocages hors réservations. Pour une dépense déjà réservée, cocher la réservation sur le flux négatif. Elle réduit le disponible une seule fois jusqu’au rapprochement. Le compte unique ou celui choisi par défaut reçoit les échéances non affectées. Un immeuble filtre les flux sans lui attribuer le compte entier.
- La réserve couvre par défaut trois mois glissants de dette, charges et taxes ouvertes, majorés du complément mensuel hors échéancier. Les dépenses imprévues frappent le premier jour. Les impayés sont reportés à aujourd’hui puis décalés ou exclus selon le scénario. La vacance vise les loyers théoriques. Vérifier les périodes partielles et les baux délégués. Le solde créditeur de TVA du 4455 est positionnée à titre indicatif aujourd’hui. Ne saisir que des flux complémentaires absents des sources.
- Saisir une même référence de paire sur deux virements opposés de sociétés distinctes. Seules les paires non ambiguës sont neutralisées au groupe. Une convention commune et deux plafonds positifs permettent une suggestion indicative à contrôler. Les propositions ne sont pas cumulables.
- Pour chaque opération ponctuelle, indiquer l’identifiant de transaction ou la référence externe stable sur le même compte. Un retrait exige un justificatif GED. Le net doit correspondre au crédit. Les demandes sont exclues des entrées prévues. Saisir les distributions séparément.
- Pour rejouer un relevé manuel, conserver les identifiants bancaires originaux. Sans référence commune, vérifier manuellement les ressemblances signalées avant import. Aucun rapprochement sur le seul libellé, montant ou jour.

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
- Le calcul utilise un taux annuel fixe au centième de point, des jours calendaires réels, la base 360 ou 365 et une durée en jours. Il commence au crédit de l’emprunteur et exclut le jour du remboursement crédité chez le prêteur. La date d’opération sert de repli quand la valeur est inconnue. Les fractions de centime restent dans le cumul. Les intérêts sont simples. La convention détermine la priorité entre intérêts et capital et le maintien du taux ou son arrêt à l’échéance. Les taux variables, paliers, pénalités et intérêts composés ne sont pas modélisés.
- Dans Suivi des arbitrages, chaque versement utilise une nouvelle référence MR affichée sur l’avance. Les deux opérations importées doivent être opposées, porter le même code et utiliser les comptes d’origine en sens inverse. Si le code manque, le gestionnaire habilité dans les deux sociétés peut lier les identifiants des deux mouvements après contrôle. Un paiement partiel réduit le capital selon la priorité choisie. Le calcul est reconstitué à partir des relevés, sans créer d’écriture comptable.
- Le récapitulatif de trésorerie prévient le gestionnaire à J−7 puis quotidiennement à partir de l’échéance. Toute anomalie déclenche également un rappel quotidien. Le suivi s’arrête quand le capital et les intérêts sont soldés et les anomalies levées. Une alerte de réserve indépendante peut subsister.
