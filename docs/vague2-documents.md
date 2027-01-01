# Dataroom · contrôler une reprise fictive

## Parcours

Dans la liste des datarooms, déplier « Contrôler les pièces après reprise · Simulation ». Les seules commandes de cet exercice sont les deux sélecteurs et « Vérifier la reprise ». Les commandes habituelles de la dataroom restent indépendantes. Ne pas les utiliser pour cette recette.

1. Choisir A et « Reprise complète ». Vérifier deux fois. À chaque passage, le lot A contient A-original v2 (dépôt fictif, 12 octets) et A-copie v2 (atelier de simulation, 9 octets). La copie indique A-original v2 comme source. Ouvrir les détails pour comparer les deux empreintes SHA-256 calculées avec leurs références respectives. Elles concordent chacune avec leur référence et diffèrent entre elles.
2. Lire « Preuve prête pour revue » et « Partage fermé ». La preuve est un constat temporaire de concordance. La copie dite signée est une chaîne fictive. Aucune signature créée ou vérifiée, aucun certificat, aucune preuve conservée.
3. Changer de scénario. Le constat disparaît. Relancer le contrôle. Une seule anomalie suffit pour refuser le partage du lot et bloquer la préparation de preuve. Pour corriger dans cet exercice, revenir à la reprise complète et vérifier de nouveau.
4. Passer à B. Vérifier la remise à zéro, puis les références B du lot B. Rejouer les mêmes scénarios. « Autre société » ne restitue aucune observation étrangère. Un changement du contexte société de la liste remonte également le panneau fermé, sans rapport. Le sélecteur fictif ne modifie aucun droit.

## Résultats attendus pour chaque société

| Cas | Constat |
| --- | --- |
| Référence absente ou contenu indisponible | Distinguer une entrée manquante d’une entrée sans contenu après reprise |
| Troncature ou modification à longueur constante | Taille et empreinte différentes, ou empreinte seule |
| Ancienne version | v1 retrouvée au lieu de v2, empreinte différente |
| Autre pièce ou substitution par la copie | Identité refusée |
| Autre dossier ou société | Rattachement refusé avant lecture du contenu |
| Provenance différente | Refus même si les octets concordent |
| Validité échue | Refus dès le 28 décembre 2026 à 12 h UTC, instant de référence inclus |
| Accès révoqué ou pièce masquée | Aucun contenu comparé |
| Mauvaise version source ou copie identique | Filiation incorrecte ou absence de distinction avec l’original |
| Calcul indisponible | Refus si le navigateur ne peut pas calculer l’empreinte |

## Portée et retour

Les filtres de suppression et de visibilité de dataroom-documents, les accès de dataroom-share-access et les révisions de dataroom-signature-policy existent déjà. Ce contrôle local ne les modifie pas. Aucun appel de stockage, fichier, lien de partage, invitation, paiement ou écriture métier. Plafond de 2 Go et fermeture des usages payants inchangés. Le rapport disparaît au rechargement.

Recette locale avec les dépendances existantes, depuis la copie indépendante.

```sh
node_modules/.bin/vitest run controle-pieces src/lib/dataroom-index.test.ts 'src/app/(app)/dataroom/page.test.tsx'
```

Les tests exercent le moteur et la liste rendue sous jsdom. Aucune session authentifiée, restauration de stockage ou validation du partage réel. Le pilote reste chargé de la relecture indépendante, de toute intégration et d’une décision séparée sur un éventuel contrôle serveur avant partage.

Pour retrouver la base dans une autre copie, depuis la racine de cette livraison, sans modifier la livraison ni une branche existante, utiliser un répertoire neuf et vide.

```sh
source_locale="$PWD"
retour=$(mktemp -d)
git -C "$retour" init -q
git -C "$retour" fetch --no-tags "$source_locale" 964c88dd35b44cc4a5bb23f9b019ffef7e40988c
git -C "$retour" checkout --detach FETCH_HEAD
git -C "$retour" rev-parse HEAD
git -C "$retour" remote
```

Vérifier la référence complète ci-dessus et l’absence de dépôt distant. Aucune donnée à restaurer pour ce panneau.

## Complément G05 et V23 · revue avant fermeture

Le repli de cet essai local revient à la cible sans V23. Arbre attendu de la cible 19d909548c41545c42469342cb47416d0c583847.

Dans le même panneau, choisir un scénario puis vérifier la reprise. Chaque scénario repart d’un jeu fictif neuf. Le changement de société efface le rapport. Les deux pièces contrôlées concernent F22. F23 sert uniquement de témoin de calendrier. Les soldes, la restitution et le responsable sont des hypothèses de l’exercice.

| Essai | Résultat attendu |
|---|---|
| Justificatif classé en brouillon | Corriger le classement avant revue, même si les deux contenus concordent |
| Preuve arrivée à échéance ou liée à v1 | Les deux contenus v2 restent conformes. Renouveler la preuve pour la bonne version et préserver les éléments antérieurs |
| Accès aux archives non confirmé | Aucune observation des deux contenus. Reporter et faire vérifier l’accès existant et le besoin de consultation |
| Litige sur F22 | Geler seulement les versions et justificatifs pertinents de F22. Lire le motif, la date, le responsable et la prochaine revue. F23 reste au calendrier ordinaire |
| Litige résolu, recours à vérifier | Le gel demeure. Garder les observations séparées des pièces |
| Levée motivée après vérification | L’exemple suppose une résolution, les recours vérifiés et une décision motivée. Soumettre le dossier au représentant habilité |
| Dossier incomplet | Reporter pour rapprochement des soldes, désignation du responsable et vérification de la restitution |

Le [principe approuvé](conservation.md) distingue validité de la preuve, conservation métier et rotation technique. F22 reprend les repères du guide au 15 juin et au 31 décembre 2032. Le plus tardif commande la revue ordinaire. Les tests couvrent la transition des anciennes échéances des 31 décembre 2026, 1er et 2 janvier 2027. Pour le seul exemple bissextile, le calcul retient le dernier jour de février si nécessaire, convention à confirmer avant usage réel.

Seules les factures fictives cumulant les deux repères sont calculées. Un brouillon se revoit en fin de projet puis annuellement si sa conservation reste justifiée. Une copie de reprise relève d’une rotation à définir séparément. Pour les autres familles, consulter le tableau du guide. À échéance, examiner les motifs encore valables et documenter toute décision distincte. Aucune suppression automatique ni conservation indéfinie par défaut.

Le panneau ne conserve aucun historique. Il ne valide ni une habilitation réelle ni la présence physique de toutes les archives v1. Aucun bouton de gel, de levée, de fermeture ou de partage. Le représentant habilité doit encore examiner l’ensemble des dossiers, soldes, mandats et restitutions. La désignation du responsable et la forme de la trace de décision relèvent du pilote.

## E02 et E12 · grille de chiffrage à compléter

Attendre le devis existant sans relance. Relever la devise, les taxes, la période, l’engagement minimal, les frais initiaux, le forfait, le nombre d’enveloppes incluses, les paliers, le prix du dépassement et les options de vérification d’identité, d’API et de conservation des preuves. Vérifier comment sont décomptés les envois annulés, expirés, renouvelés et multisignataires.

Comparer par exemple 10, 50 et 100 enveloppes mensuelles sur douze mois à volume constant. Pour chaque volume, additionner forfait annuel, dépassements calculés selon la période du devis, options et frais initiaux de première année. Diviser par les dossiers effectivement terminés pour le coût unitaire, qui reste indéterminé si aucun dossier n’aboutit.

| Capacité fictive par société | Écart au plafond de 2 Go | Écart annuel à pleine occupation pour 10 sociétés |
|---|---|---|
| 2 Go | 0 Go | 0 Go-mois |
| 10 Go | 8 Go | 960 Go-mois |
| 25 Go | 23 Go | 2 760 Go-mois |

Ces écarts décrivent la capacité utile. Pour chiffrer, relever séparément l’occupation moyenne mensuelle des originaux, versions, preuves, archives gelées et sauvegardes. Éviter de compter deux fois une pièce gelée déjà incluse. Appliquer les tarifs par palier après franchise et ajouter lectures, écritures, transferts sortants et restaurations. Comparer les totaux annuels à la référence 2 Go. Aucun tarif reçu dans cet exercice, aucune estimation en euros, aucun achat. Le plafond de 2 Go et les usages payants restent inchangés.
