# MyGestia — Parcours fonctionnels des API et actions serveur

## Relancer les scénarios

Depuis le dossier du projet, exécuter les dix suites avec les dépendances de développement installées.

```sh
npx vitest run src/test/payment-workflows-postgres.test.ts src/test/directory-workflows-postgres.test.ts src/test/ticket-workflows-postgres.test.ts src/test/charge-workflows-postgres.test.ts src/test/bank-workflows-postgres.test.ts src/test/property-workflows-postgres.test.ts src/test/empty-company-postgres.test.ts src/test/service-workflows-postgres.test.ts src/test/route-adapters.test.ts src/test/society-isolation-postgres.test.ts
```

Chaque suite PostgreSQL démarre une base PGlite en mémoire et utilise le client Prisma du projet sur un port local. Les migrations sont appliquées avant les données fictives. Les neuf suites PostgreSQL réactivent les clés étrangères avec `SET session_replication_role = origin` avant la création des données. Les tests simulent les sessions, les courriels et les services tiers. Ils ne nécessitent ni identifiants réels ni base distante.

| Suite | Cas | Résultats attendus représentatifs |
|---|---:|---|
| [Encaissements](../src/test/payment-workflows-postgres.test.ts) | 24 | Le règlement crédite le compte locataire et débite la banque. Un refus comptable annule toute la transaction. |
| [Annuaire et assurances](../src/test/directory-workflows-postgres.test.ts) | 42 | Les contacts homonymes conservent leurs coordonnées propres. Une échéance corrigée réinitialise la relance du dossier concerné. |
| [Tickets des locataires](../src/test/ticket-workflows-postgres.test.ts) | 38 | La liste du gestionnaire concorde avec le portail du locataire fictif. Une réponse à un ticket résolu relance le traitement. |
| [Charges locatives](../src/test/charge-workflows-postgres.test.ts) | 72 | Deux immeubles homonymes avec un lot vacant sur deux donnent des charges imputables de 70 € et 60 €. |
| [Relevés bancaires](../src/test/bank-workflows-postgres.test.ts) | 19 | Importer deux fois le même relevé conserve le solde obtenu au premier import. Les règles de catégorisation dépendent de la société. |
| [Gestion immobilière](../src/test/property-workflows-postgres.test.ts) | 160 | Chaque société retrouve ses propres lots de même numéro. Un ajustement de 10,50 € plus 20 % de TVA et une remise de 2,50 € donnent 10,10 €. Après import le solde atteint 20,20 €, puis revient à 10,10 € après annulation. Le relevé et le calcul du solde concordent. |
| [Société neuve](../src/test/empty-company-postgres.test.ts) | 50 | Les listes sont vides, les compteurs de synchronisation sont à zéro et les opérations sur des fiches absentes renvoient le résultat métier attendu. Les intégrations non configurées restent locales. |
| [Routes et services](../src/test/service-workflows-postgres.test.ts) | 30 | Création et relecture d’un compte, prérequis SIRET des exports FEC, génération du PDF du tableau de bord, états de tâches planifiées et agrégation des réponses fictives. |
| [Isolation entre sociétés](../src/test/society-isolation-postgres.test.ts) | 16 | Un refus laisse le règlement et le budget inchangés. Aucun lien n’est signé pour une pièce bloquée. Un refus intervient avant tout appel à PISTE. |
| [Délégation et texte public](../src/test/route-adapters.test.ts) | 3 | GET et POST sont transmis aux gestionnaires NextAuth simulés. Les deux versions du texte public sont cohérentes. |

## Vérifier les droits entre sociétés

Lancer séparément les 16 scénarios avec `npx vitest run src/test/society-isolation-postgres.test.ts`. GitHub Actions les vérifie dans « Unit Tests » sur les demandes de fusion et les envois vers `main`. L’étape échoue si moins de 16 cas sont présents ou si un cas est ignoré. La suite participe aussi à la mesure de couverture générale.

Deux SCI fictives partagent quatre profils de test, dont un utilisateur sans rattachement. Les scénarios vérifient la révocation puis le rétablissement des droits de banque et de contacts, les règlements et les budgets dans les deux sociétés, ainsi que le filtrage des relations historiques incohérentes. Une dataroom de quatre pièces vérifie les autorisations globales et individuelles. Le stockage et PISTE sont simulés. Les tests vérifient les appels effectués et les réponses en cas de refus, de succès ou de panne.

## Interpréter la couverture

Vitest avec V8 mesure les appels de fonctions. Pour la passe du 23 décembre 2026, les compteurs ont été rapprochés des déclarations TypeScript par fichier, nom et ligne. Les réexportations d’une même fonction sont comptées une seule fois. La mesure inclut les appels indirects. Le test de délégation NextAuth est compté séparément car les deux fonctions sont fournies par la bibliothèque.

Une fonction exécutée peut n’avoir parcouru qu’une branche, par exemple la réponse à un dossier vide. Un résultat positif ne démontre ni la réussite de chaque intégration tierce, ni la validation de toutes les permissions par point d’entrée. Consulter aussi le [référentiel des accès](referentiel-securite-api-actions.md).

## Combinaisons de droits des contrôles communs

```sh
npx vitest run src/test/access-contracts.test.ts
```

Les 128 tests paramétrés de la matrice utilisent un même utilisateur gestionnaire dans A et administrateur de société dans B. Les adhésions Prisma, la session et la sélection de société sont simulées. Pour chaque module, les huit ensembles de droits explicites de A sont croisés avec les huit de B, y compris la liste vide. Le test alterne la société courante et demande successivement la lecture, l’écriture et la suppression.

Les 16 × 8 × 8 × 2 × 3 = 6 144 décisions sont vérifiées sur trois fonctions. Si le droit figure dans la société sélectionnée, les trois doivent restituer l’utilisateur et cette société. Sinon, le contrôle API doit répondre HTTP 403, le contrôle facultatif d’action doit renvoyer `null` et le contrôle obligatoire doit lever `ForbiddenError`.

Ces tests portent sur la sélection du contexte et les permissions explicites. Ils ne mesurent ni le filtrage des enregistrements en base ni le passage de chaque méthode ou action par ces contrôles.

## Grilles de rôles, facturation et relevés

```sh
npx vitest run src/test/role-defaults.test.ts src/lib/lease-exit-invoice.test.ts src/test/property-workflows-postgres.test.ts
```

- [Grilles des rôles](../src/test/role-defaults.test.ts) — 25 comparaisons de seuils et 80 couples rôle et module. Pour chaque couple, le même utilisateur a les droits par défaut chez Atlas et une grille limitée à l’écriture des charges chez Boreal. Les droits affichés et les trois décisions individuelles sont comparés à une table d’attentes indépendante. Ces tests utilisent des adhésions simulées.
- [Factures de sortie](../src/lib/lease-exit-invoice.test.ts) — sept périodes à 100 € HT par jour, dont le 29 février 2028 et une entrée en décembre avec sortie le 1er janvier. Chaque jour du dernier mois occupé compte pour 120 € TTC à 20 % de TVA.
- [Registre et relevés](../src/test/property-workflows-postgres.test.ts) — onze recherches comparent les lignes, le total et l’export de la facture TEST-001 de 960 € TTC, exigible le 10 février 2025. Dans chacune des deux sociétés, quatre relevés donnent respectivement 0 €, 249,99 €, −0,01 € et 0,01 €. La prévisualisation et l’annulation laissent un solde nul.

## Changement de rôle et gestion de deux portefeuilles

```sh
npx vitest run src/lib/permissions-request-memo.test.ts src/lib/society-quota.test.ts src/test/property-workflows-postgres.test.ts
```

- Les 25 couples de rôles successifs chez Atlas comprennent cinq cas sans changement. Dans chacune des deux requêtes React simulées, l’utilisateur passe chez Boréal où il reste comptable, puis retourne chez Atlas. Les décisions d’écriture sur les baux et la banque suivent le rôle local. Chaque requête lit une adhésion par société.
- Les 32 cas de quotas croisent les quatre offres des deux sociétés avec un compteur en mémoire et un Redis simulé. Après le refus de deux unités, la dernière unité reste disponible. Janvier et le deuxième service commencent avec un compteur neuf, tandis que décembre reste au plafond.
- Les 12 scénarios PostgreSQL Est et Ouest utilisent deux immeubles Les Lilas, deux lots 01 de 42 et 65 m² et deux locataires Lou Martin. Un règlement solde uniquement le relevé concerné et son annulation rétablit le solde de 720 ou 930 €. Les réservations de places sont vérifiées dans des transactions successives avec des plafonds de zéro, une et deux places. Elles ne simulent pas la concurrence de plusieurs connexions.

## Cycle des adhésions et opérations sur des données homonymes

Dans `src/lib/permissions-request-memo.test.ts`, les 48 scénarios croisent les 16 modules et les trois droits explicites. Le test simule cinq requêtes successives pour Camille chez Atlas. Le droit est accordé, retiré, rétabli, puis Camille quitte la société et revient avec une grille vide. À chaque étape, Lou conserve son droit chez Atlas et la grille de Camille chez Boréal reste vide pour ce module.

Dans `src/test/property-workflows-postgres.test.ts`, chaque société Est et Ouest est tour à tour la première à réaliser les opérations suivantes.

- Importer un relevé de frais de 12,35 €, un acompte de 100 € ou un crédit de 1 000 €. Un deuxième import identique dans le même dossier doit être refusé. L'autre société peut importer les mêmes lignes. Les deux annulations successives doivent restaurer les soldes de départ. Le calcul du solde et le relevé doivent concorder à chaque étape.
- Modifier la surface du lot 01 à 51,25 m², vérifier la surface du lot homonyme, puis restaurer la surface initiale.
- Modifier puis retirer un contact et vérifier que le contact homonyme de l'autre dossier garde son rôle.
- Enregistrer deux DPE datés du même jour. Le retrait de celui classé B laisse celui classé D rattaché à son immeuble.

Ces scénarios utilisent les actions métier locales avec une base PostgreSQL éphémère. Le cycle d'adhésion utilise des doublures de Prisma et du cache React.

## Seuils de rôle et financement

```sh
npx vitest run src/test/role-defaults.test.ts src/test/property-workflows-postgres.test.ts
```

La matrice unitaire croise cinq rôles, cinq seuils et seize modules, soit 400 scénarios. Chaque scénario vérifie trois droits dans deux sociétés. Atlas applique la grille par défaut du rôle et Boréal les droits complémentaires pour le module testé. L’opération requiert à la fois le seuil et le droit local. Ces 2 400 décisions portent sur la fonction commune `requireSocietyAccess`.

Les 18 parcours PostgreSQL utilisent deux sociétés fictives, Nord et Sud, avec des capitaux de 1 200 € et 2 400 €. Chaque société est tour à tour celle dans laquelle le gestionnaire intervient.

- Huit scénarios vérifient les échéances de prêts amortissables, in fine, obligataires et à remboursement unique. Le départ au 31 janvier 2028 permet de vérifier les fins de mois. Le pointage, son annulation et la suppression du prêt laissent le prêt homonyme de l’autre société en place.
- Quatre scénarios corrigent un apport ou un retrait de 125,25 € à 75,50 €, puis l’annulent. Les mouvements et le solde du compte courant doivent concorder.
- Six scénarios révisent de 45,25 € le budget annuel ou celui de janvier ou décembre sur le compte 615000. La mise à jour conserve l’identifiant de la ligne et le montant de l’autre société reste inchangé.

## Personnalisation des droits et journaux comptables

```sh
npx vitest run src/test/role-defaults.test.ts src/test/property-workflows-postgres.test.ts
```

Les 128 cas de personnalisation couvrent les seize clés reconnues par `updateModulePermissionsSchema` et les huit sous-ensembles de lecture, écriture et suppression. Le test sérialise chaque sélection en JSON, la valide, puis simule son enregistrement et sa remise à zéro dans Prisma. Une grille explicite vide doit rester vide. Une grille nulle rétablit les droits du gestionnaire. Les seize modules du second dossier doivent conserver les droits du comptable. Le test ne pilote pas le formulaire dans un navigateur.

Les 32 cas comptables portent sur deux sociétés, Rive et Parc. Elles utilisent les comptes 512000 et 706000 et les mêmes pièces BQ-01 à BQ-03. Les loyers de départ sont de 100,25 € et 270,75 €. Les deux encaissements suivants de 10,01 € et 15,24 € portent les soldes débiteurs à 125,50 € et 296 €. Les crédits correspondants doivent équilibrer la balance.

- Vérifier cinq intervalles de dates par société, dont le 29 février 2028 seul.
- Contrôler le solde cumulé des deux comptes, à raison d'une ligne par page du grand livre.
- Comparer les filtres BANQUE et BQUE et vérifier que le journal OD reste vide.
- Refuser une pièce déséquilibrée d'un centime et vérifier son absence en base.
- Réviser puis supprimer le brouillon de 2029 en conservant la balance de 2028.
- Distinguer une date sans exercice, un exercice clôturé et une date hors de l'exercice choisi. Aucun de ces refus ne doit enregistrer de pièce.
- Valider deux brouillons en dédupliquant les références. Une sélection mêlant une écriture validée et un brouillon doit laisser ce dernier en brouillon.

## Sélection de société et relevés bancaires

```sh
npx vitest run src/test/access-contracts.test.ts import-statement-audit.test.tsx src/test/bank-workflows-postgres.test.ts
```

- Les 48 cas de sélection alternent une sélection vide, A, B, A et une sélection vide. Le contexte facultatif doit suivre le droit local pour chacun des seize modules et chacun des trois droits.
- Le test d'écran charge le parseur réel avant le rendu et simule l'action serveur. Trois fichiers valides couvrent le 29 février, un débit et un crédit d'un centime. Un fichier mixte exige la confirmation explicite des lignes en erreur.
- Les 19 tests PostgreSQL exercent séparément les actions bancaires. Jade et Opale enregistrent les mêmes références avec deux règles de catégorisation. Le compte manuel recalcule son solde à partir du solde initial. Un compte synchronisé simulé conserve les 50 € d'historique déjà compris dans son solde. Les tests contrôlent aussi les corrections de solde, le décompte des lignes et la désactivation suivie de la réactivation. Aucun connecteur externe n'est appelé.

## Transfert de propriété et charges locatives

```sh
npx vitest run src/lib/permissions-request-memo.test.ts src/test/charge-workflows-postgres.test.ts
```

Les 32 tests unitaires simulent un changement de propriétaire entre deux requêtes React pour chacun des seize modules, avec rattachement direct ou par fiche propriétaire. Lou cède Atlas à Camille et conserve Boréal. Dans chaque société, le membre qui n’en est pas propriétaire dispose uniquement de la lecture du module. Le test vérifie les décisions locales pour les deux membres. Les données Prisma simulées représentent les états avant et après le transfert. Le test ne réalise aucune cession réelle.

Les deux sociétés fictives Azur et Corail ont chacune un immeuble Les Lilas, un bail commercial sur le lot 01 et un lot 02 vacant. En 2028, les 100 € d’eau sont récupérables en totalité, les 30 € d’honoraires restent au propriétaire et les 80 € d’entretien sont récupérables à 50 % chez Azur et 25 % chez Corail. La répartition par nombre de lots donne respectivement 70 € sur 140 € et 60 € sur 120 € à imputer au locataire, sans provision appelée.

Les contrôles portent aussi sur les exercices voisins, les recherches et tris, la détection d’une seconde saisie, le recalcul après correction et suppression d’une facture et les modèles de catégories de même nom.

Les 42 cas de charges comprennent six modifications temporaires du taux mixte (0 %, 60 % et 100 % dans chaque société) et quatre factures à cheval sur deux exercices. Une facture de 40 € du 31 décembre au 1er janvier se répartit à parts égales. Une facture de 100 € du 30 décembre au 3 janvier se répartit à hauteur de 40 € en décembre et de 60 € en janvier. La moitié de chaque part reste au bailleur dans ces deux immeubles.

## Provisions du bail commercial et reprise des lectures

```sh
npx vitest run src/lib/permissions-request-memo.test.ts src/lib/provision-dates.test.ts src/test/charge-workflows-postgres.test.ts
```

- Les 48 cas de reprise croisent les 16 modules et les trois droits. Deux appels simultanés chez Atlas partagent la première lecture interrompue. La tentative suivante relit l’adhésion. Chez Boréal, l’adhésion déjà lue reste disponible et la décision reste inchangée. Le cache React et Prisma sont simulés.
- Les 11 cas de dates couvrent les bornes inclusives, les bornes absentes et les journées civiles parisiennes du 29 février, du 1er janvier et des changements d’heure.
- Les 30 parcours de provisions complètent les 42 cas de charges. Les deux baux fictifs portent la même rubrique d’entretien, de 75 € chez Azur et de 125 € chez Corail. La création, la modification, la désactivation, la réactivation et la suppression passent par les actions serveur. Les appels et les avoirs sont insérés directement par Prisma pour tester le calcul du budget.

La provision au contrat seule ne contribue pas au budget appelé. Une facture validée ou envoyée contribue pour le montant HT de sa ligne de provision, quel que soit le paiement. Le loyer de 800 €, les brouillons et les pièces annulées sont exclus. Un avoir validé de 25 € réduit la provision à 50 € ou 100 €. Une période couvrant uniquement le 31 décembre et le 1er janvier répartit le montant à parts égales entre les deux exercices.

Les [tests des textes du décompte](../src/lib/charge-statement-rules.test.ts) vérifient le modèle choisi pour chacun des 21 types de bail Prisma et l’année affichée pour trois exercices commerciaux. Le typage exige un modèle attendu pour chaque nouveau type de bail. Ces tests vérifient le comportement de l’application et ne valident pas juridiquement les textes.

## Demandes des locataires et édition des droits

```sh
npx vitest run src/test/ticket-workflows-postgres.test.ts src/test/role-defaults.test.ts
```

La suite de tickets utilise les fonctions métier du portail après identification du locataire et les actions du gestionnaire avec une session simulée. Elle ne pilote pas le navigateur. Les deux sociétés Aube et Dune ont chacune un gestionnaire et un locataire nommé Lou Martin, avec des adresses distinctes. Les 19 scénarios par société couvrent les dix catégories, les quatre priorités, la reprise des échanges après attente ou résolution, la clôture suivie d’une réouverture, le quota de courriels et les listes de demandes homonymes. Les tests vérifient les destinataires des appels simulés. Aucun message ne quitte le processus.

Les 80 scénarios d’édition locale croisent les cinq rôles et les seize modules. Chaque test modifie en mémoire une grille de droits par défaut, puis compare les autres modules, la grille de la deuxième société et les grilles recréées aux valeurs attendues. La persistance des modifications et les décisions d’accès en base sont hors du périmètre de ces 80 tests.

## Calendrier du décompte

Les 15 scénarios de [charge-calendar.test.ts](../src/test/charge-calendar.test.ts) vérifient les dates calculées par l’application. Ils couvrent les fins de mois, l’année bissextile, la première réception et le dernier envoi dans une liste non triée, le bail mobilité et les avis distincts de trois immeubles commerciaux. Le passage à minuit est testé en heure de Paris avec des instants UTC fixes. Ces contrôles ne constituent pas une validation juridique des délais.

```sh
npx vitest run src/test/charge-calendar.test.ts
```

## Annuaire, assurances et affichage des commandes

```sh
npx vitest run src/test/directory-workflows-postgres.test.ts src/test/role-defaults.test.ts
```

- Les 20 cas d’annuaire comparent les deux méthodes GET de liste et de détail aux actions de gestion dans les sociétés Ambre et Quartz. Chaque société possède sept contacts actifs du même nom et une fiche inactive. Les contrôles portent sur le type, les coordonnées, le retrait du courriel et le refus d'une modification contenant une adresse mal formée.
- Les 22 cas d’assurance fixent la date au 15 janvier 2027. Une correction valide efface la date de relance et produit un appel simulé au journal d’audit. Une date refusée laisse les données inchangées. Les cas incluent les seuils de 29 et 30 jours, le 29 février, la limite de trois ans et un dossier sans attestation. Les dépôts sont représentés par des données en base, sans fichier réel.
- Les 80 cas unitaires de `canManageModule` croisent cinq rôles et seize modules. Chaque cas compare la grille par défaut et les huit sélections explicites dans deux sociétés. Les attentes portent sur la fonction qui détermine l’affichage des commandes de modification et de suppression. Elles ne mesurent ni le rendu du navigateur ni l’exécution des actions serveur.

## Annuaire administrateur et encaissements

```sh
npx vitest run src/test/admin-directory.test.ts src/test/payment-workflows-postgres.test.ts
```

Les 25 cas unitaires de l’annuaire combinent les cinq rôles de Lou dans deux sociétés. Une doublure de Prisma représente les équipes, un collaborateur commun et un administrateur d’une troisième société. Les attentes distinguent la visibilité globale, l’union des équipes administrées sans doublon et une liste vide. Deux cas PostgreSQL vérifient en complément les listes des administrateurs de Roche et Pin ainsi que celle du comptable commun.

Les 22 autres parcours PostgreSQL utilisent des factures de 750 € et 960 € avec des locataires homonymes. Chaque encaissement réussi produit une écriture dans le journal de banque, avec un débit du compte 512000 et un crédit du compte 411000 dans la société concernée.

- Un acompte de 0,25 €, 100 € ou 325,75 € laisse la facture partiellement payée. Le dernier versement la solde et programme la quittance. Une refacturation soldée ne programme aucune quittance.
- Un paiement daté de 2027, exercice clos, ou de 2029, exercice absent, laisse les écritures et paiements inchangés. La nouvelle tentative au 31 décembre 2028 crée un seul paiement et une seule écriture.
- Les brouillons, factures annulées, quittances, montants nuls ou négatifs ne produisent pas d’encaissement.

La session, les événements externes et la file de tâches différées sont simulés. Le test vérifie la programmation de la quittance sans générer ni envoyer le document.

## Rapprochement des justificatifs

Les 21 tests de [rapprochement](../src/test/expense-documents.test.ts) donnent à `inspectExpense` une charge d’eau de 1 250,45 € pour février 2028 et des textes fictifs. Ils vérifient les formats de montant, les différences d’un centime, la devise, les références d’immeuble et de catégorie, le fournisseur et les jours de début et de fin. Deux exemplaires d’une pièce doivent produire une seule occurrence de chaque motif de vérification. La lecture optique des originaux ne fait pas partie de cette suite.

```sh
npx vitest run src/test/expense-documents.test.ts
```
