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
